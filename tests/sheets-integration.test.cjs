const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./sheets-fixture.cjs');
const records = require('../js/records');

const registration = { kind: 'rsvp', recordId: 'registration-1', revision: 'revision-1', issuedAt: '2026-11-19T12:00:00Z',
  nome: 'Família Teste', telefone: '0000000000', presenca: 'Confirmado', adultos: 2, criancas: 2,
  codigoIngresso: 'NOAH-1-TEST1234', detalhesCriancas: JSON.stringify([{ name: 'Bebê', age: 0 }, { name: 'Jovem', age: 15 }]),
  mensagem: 'Querido Noah, um abraço!' };

test('Apps Script autentica o resumo e lê a mesma origem dos registros', () => {
  const f = fixture();
  assert.equal(f.post(registration).result, 'success');
  assert.equal(f.post({ action: 'dashboard', password: 'errada' }).result, 'error');
  const data = f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD });
  assert.equal(data.source, 'sheet');
  const result = records.dashboard(data);
  assert.equal(result.summary.people, 4);
  assert.equal(result.summary.favors, 5);
  assert.equal(result.summary.messages, 1);
  assert.equal(data.messages[0].recipient, 'Pequeno Xerife Noah');
  assert.equal(f.sheets.get('Recados para o Noah').rows.length, 2);
});

test('recados são confirmados, idempotentes, públicos sem dados de contato e arquiváveis', () => {
  const f = fixture();
  f.post(registration);
  const message = { kind: 'message', recordId: 'message-1', revision: 'message-v1', issuedAt: '2026-11-19T13:00:00Z', nome: 'Vovó', mensagem: 'Carta para o futuro' };
  assert.equal(f.post(message).recordId, message.recordId);
  assert.equal(f.post(message).revision, message.revision);
  assert.equal(f.sheets.get('Recados para o Noah').rows.length, 3);
  const publicData = f.post({ action: 'publicMessages' });
  assert.equal(publicData.messages.length, 2);
  assert.ok(publicData.messages.every(item => !('phone' in item) && !('ticketCode' in item) && !('rsvpId' in item)));
  assert.equal(f.post({ action: 'archiveMessage', id: 'message-1', password: fixture.ADMIN_PASSWORD }).result, 'success');
  f.post(message);
  assert.equal(f.post({ action: 'publicMessages' }).messages.length, 1);
  assert.equal(f.sheets.get('Recados para o Noah').rows[2][7], 'archived');
  assert.equal(f.post({ kind: 'message', recordId: 'bad', nome: 'Sem texto' }).result, 'error');
});

test('voucher só pode ser entregue uma vez e cancelamento atualiza o resumo da planilha', () => {
  const f = fixture();
  f.post(registration);
  const action = { action: 'redeemVoucher', password: fixture.ADMIN_PASSWORD, code: 'VOUCH-RED-TEST1234-1' };
  assert.equal(f.post(action).result, 'success');
  assert.equal(f.post(action).result, 'error');
  assert.equal(records.dashboard(f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD })).rsvps[0].vouchers[0].redeemed, true);
  assert.equal(f.post({ action: 'cancelRsvp', password: fixture.ADMIN_PASSWORD, id: registration.recordId }).result, 'success');
  assert.equal(records.dashboard(f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD })).summary.people, 0);
  assert.equal(f.sheets.get('Confirmações').rows.length, 2);
});

test('distintivo continua exigindo formulário e fica visível no painel', () => {
  const f = fixture();
  const hunter = { kind: 'hunter', recordId: 'hunter-12345678', revision: 'hunt-v1', rsvpId: registration.recordId,
    codigoIngresso: registration.codigoIngresso, encontrados: [1, 2, 3, 4, 5], codigoDistintivo: 'ALIEN-TEST12345678' };
  assert.equal(f.post(hunter).result, 'error');
  f.post(registration);
  assert.equal(f.post(hunter).result, 'success');
  const data = records.dashboard(f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD }));
  assert.equal(data.summary.badges, 1);
  assert.equal(data.rsvps[0].badgeStatus, 'Sim');
});

test('planilha separa vouchers por idade, exige escolha e mantém histórico de entregas', () => {
  const f = fixture();
  const data = { ...registration, criancas: 4, detalhesCriancas: JSON.stringify([0, 12, 13, 17].map(age => ({ name: 'Idade ' + age, age }))) };
  assert.equal(f.post({ ...data, detalhesCriancas: JSON.stringify([{ age: '' }]) }).result, 'error');
  assert.equal(f.post(data).result, 'success');
  let rows = f.sheets.get('Vouchers').rows;
  assert.deepEqual(rows.slice(1).map(row => [row[2], row[3], row[5], row[6]]),
    [[0, 'Criança', 3, 'Disponível'], [12, 'Criança', 3, 'Disponível'], [13, 'Pré-adolescente', 2, 'Disponível'], [17, 'Pré-adolescente', 2, 'Disponível']]);
  const action = { action: 'redeemVoucher', password: fixture.ADMIN_PASSWORD, code: 'VOUCH-GOLD-TEST1234-4' };
  assert.equal(f.post(action).result, 'success');
  assert.equal(f.post(action).result, 'error');
  assert.equal(rows[4][6], 'Entregue');
  assert.equal(f.sheets.get('Entregas de lembrancinhas').rows[1][4], 2);
  assert.deepEqual(f.sheets.get('Entregas de lembrancinhas').rows[1].slice(6), [17, 'Pré-adolescente']);
  f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD });
  assert.equal(rows.length, 5);
  assert.equal(f.post({ action: 'cancelRsvp', password: fixture.ADMIN_PASSWORD, id: registration.recordId }).result, 'success');
  assert.ok(rows.slice(1).every(row => row[6] === 'Cancelado'));
  assert.equal(f.sheets.get('Entregas de lembrancinhas').rows.length, 2);
});

test('a fase oficial recusa filas antigas e não recria registros dos testes', () => {
  const f = fixture();
  assert.equal(f.post({ ...registration, campaignId: undefined }).result, 'error');
  assert.equal(f.post({ ...registration, campaignId: 'fase-de-testes' }).result, 'error');
  assert.equal(f.sheets.size, 0);
  assert.equal(f.post(registration).result, 'success');
  assert.equal(f.post({ action: 'redeemVoucher', password: fixture.ADMIN_PASSWORD, code: 'VOUCH-RED-TEST1234-1', campaignId: 'fase-de-testes' }).result, 'error');
  assert.equal(f.sheets.get('Entregas de lembrancinhas').rows.length, 1);
});


test('painel sem senha configurada recusa acesso, mantendo os recados públicos disponíveis', () => {
  const f = fixture({ adminPassword: null });
  assert.equal(f.post({ action: 'dashboard', password: '' }).result, 'error');
  assert.equal(f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD }).result, 'error');
  assert.equal(f.post({ action: 'publicMessages' }).result, 'success');
});
test('numeração opcional fica por criança na planilha e não sai no mural público', () => {
  const f = fixture();
  const toSheetPayload = require('../js/sheet-payload');
  const childrenDetails = [{ name: 'Criança Teste', age: 8, shoeSize: 27 }, { name: 'Jovem Teste', age: 15 }];
  const payload = toSheetPayload({
    id: registration.recordId, campaignId: 'noah-live-20261123-01',
    name: registration.nome, phone: registration.telefone, presence: 'Confirmado',
    adults: 2, children: 2, childrenDetails, ticketCode: registration.codigoIngresso,
    createdAt: registration.issuedAt, message: 'Parabéns!'
  }, 'rsvp', registration.revision);
  assert.match(payload.acompanhantes, /Criança Teste \(8 anos; calçado 27\), Jovem Teste \(15 anos\)/);
  assert.equal(f.post(payload).result, 'success');
  const data = f.post({ action: 'dashboard', password: fixture.ADMIN_PASSWORD });
  assert.deepEqual(data.rsvps[0].childrenDetails, childrenDetails);
  assert.doesNotMatch(JSON.stringify(f.post({ action: 'publicMessages' })), /shoeSize|calçado 27/);
});
