import { generateKeyPairSync } from 'node:crypto';
import { encryptAsWhatsapp } from '../../../../test/utils/flow-client.js';
import { decryptFlowRequest, encryptFlowResponse, FlowEndpointError, loadPrivateKey } from './flow-crypto.js';

describe('cifrado de WhatsApp Flows', () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  it('descifra el pedido y cifra la respuesta con el IV invertido', () => {
    const meta = encryptAsWhatsapp({ action: 'ping', version: '3.0' }, publicKey);
    const { body, aesKey, iv } = decryptFlowRequest(meta.request, loadPrivateKey(privateKey));
    expect(body).toEqual({ action: 'ping', version: '3.0' });
    expect(meta.decryptResponse(encryptFlowResponse({ data: { status: 'active' } }, aesKey, iv))).toEqual({ data: { status: 'active' } });
  });

  it('acepta la clave en base64 o con \\n literales (como queda en un .env)', () => {
    expect(loadPrivateKey(Buffer.from(privateKey).toString('base64')).type).toBe('private');
    expect(loadPrivateKey(privateKey.replace(/\n/g, '\\n')).type).toBe('private');
  });

  it('con otra clave responde 421 para que WhatsApp vuelva a pedir la pública', () => {
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    const meta = encryptAsWhatsapp({ action: 'ping' }, other);
    try {
      decryptFlowRequest(meta.request, loadPrivateKey(privateKey));
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(FlowEndpointError);
      expect((error as FlowEndpointError).status).toBe(421);
    }
  });
});
