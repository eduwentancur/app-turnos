import type { ConfigService } from '@nestjs/config';
import { FLOW_TOKEN_TTL_MS, FlowTokenService } from './flow-token.js';

describe('flow_token firmado', () => {
  const config = { get: (k: string) => (k === 'JWT_ACCESS_SECRET' ? 'x'.repeat(40) : undefined) } as unknown as ConfigService<never, true>;
  const tokens = new FlowTokenService(config as never);

  it('identifica negocio y cliente', () => {
    const token = tokens.sign('shop-1', '+5493764555000');
    expect(tokens.verify(token)).toMatchObject({ barbershopId: 'shop-1', phone: '+5493764555000' });
  });

  it('rechaza tokens modificados, ajenos o vencidos', () => {
    const token = tokens.sign('shop-1', '+5493764555000');
    const [payload, mac] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ b: 'shop-2', p: '+5493764555000', t: Date.now() })).toString('base64url');
    expect(tokens.verify(`${forged}.${mac}`)).toBeNull();
    expect(tokens.verify(`${payload}.x${mac.slice(1)}`)).toBeNull();
    expect(tokens.verify('basura')).toBeNull();
    expect(tokens.verify(undefined)).toBeNull();
    const old = tokens.sign('shop-1', '+5493764555000', Date.now() - FLOW_TOKEN_TTL_MS - 1000);
    expect(tokens.verify(old)).toBeNull();
  });
});
