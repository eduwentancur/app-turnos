import { estimateUsd, monthStart, toUsageMonth } from './whatsapp-usage.js';

describe('costo estimado de WhatsApp', () => {
  it('las primeras 1.000 respuestas del mes son gratis', () => {
    expect(estimateUsd(1000, 0)).toBe(0);
    expect(estimateUsd(1100, 0)).toBe(2.6);
  });

  it('las plantillas (recordatorios) se cobran siempre', () => {
    expect(estimateUsd(0, 300)).toBe(8.97);
    expect(estimateUsd(2400, 800)).toBe(60.32);
  });

  it('agrupa por mes calendario UTC', () => {
    expect(monthStart(new Date('2026-12-31T23:30:00-03:00')).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(toUsageMonth(new Date('2026-12-01T00:00:00Z'), 1200, 0)).toMatchObject({ month: '2026-12', freeServiceLeft: 0 });
  });
});
