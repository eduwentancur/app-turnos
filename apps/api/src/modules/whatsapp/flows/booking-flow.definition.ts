/**
 * Formulario de reserva de WhatsApp Flows (Flow JSON).
 * Lo sube a Meta `pnpm --filter api flows:setup`. Si se cambia, hay que volver a subirlo y publicarlo.
 *
 * Pantallas:
 *  BOOKING  servicio → (profesional) → día → horario → nombre. Cada elección pide al servidor
 *           las opciones siguientes (data_exchange), así solo se ven horarios libres reales.
 *  CONFIRM  resumen y "Confirmar turno": el servidor crea el turno y cierra el formulario.
 */

export const FLOW_SCREENS = { booking: 'BOOKING', confirm: 'CONFIRM' } as const;
export const FLOW_JSON_VERSION = '7.2';
export const FLOW_DATA_API_VERSION = '3.0';

const options = (example: { id: string; title: string }[]) => ({
  type: 'array',
  items: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } } },
  __example__: example,
});
const str = (example: string) => ({ type: 'string', __example__: example });
const bool = (example: boolean) => ({ type: 'boolean', __example__: example });

export const BOOKING_FLOW_JSON = {
  version: FLOW_JSON_VERSION,
  data_api_version: FLOW_DATA_API_VERSION,
  routing_model: { BOOKING: ['CONFIRM'], CONFIRM: [] },
  screens: [
    {
      id: FLOW_SCREENS.booking,
      title: 'Reservá tu turno',
      data: {
        intro: str('Barbería B.F · Elegí servicio, día y horario'),
        services: options([{ id: 'svc-1', title: 'Corte · $ 8.000' }]),
        professional_label: str('Barbero'),
        barbers: options([{ id: 'ANY', title: 'Cualquiera' }]),
        show_barbers: bool(false),
        dates: options([{ id: '2026-12-31', title: 'Jue 31/12 · 12 libres' }]),
        dates_enabled: bool(false),
        slots: options([{ id: '2026-12-31T20:30:00.000Z', title: '17:30' }]),
        slots_enabled: bool(false),
        customer_name: str('Juan Pérez'),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextBody', text: '${data.intro}' },
          {
            type: 'Dropdown',
            name: 'service',
            label: 'Servicio',
            required: true,
            'data-source': '${data.services}',
            'on-select-action': { name: 'data_exchange', payload: { trigger: 'service', service: '${form.service}' } },
          },
          {
            type: 'Dropdown',
            name: 'barber',
            label: '${data.professional_label}',
            required: false,
            visible: '${data.show_barbers}',
            'data-source': '${data.barbers}',
            'on-select-action': {
              name: 'data_exchange',
              payload: { trigger: 'barber', service: '${form.service}', barber: '${form.barber}' },
            },
          },
          {
            type: 'Dropdown',
            name: 'date',
            label: 'Día',
            required: true,
            enabled: '${data.dates_enabled}',
            'data-source': '${data.dates}',
            'on-select-action': {
              name: 'data_exchange',
              payload: { trigger: 'date', service: '${form.service}', barber: '${form.barber}', date: '${form.date}' },
            },
          },
          {
            type: 'Dropdown',
            name: 'slot',
            label: 'Horario',
            required: true,
            enabled: '${data.slots_enabled}',
            'data-source': '${data.slots}',
          },
          { type: 'TextInput', name: 'name', label: 'Tu nombre y apellido', 'input-type': 'text', required: true, 'init-value': '${data.customer_name}' },
          {
            type: 'Footer',
            label: 'Continuar',
            'on-click-action': {
              name: 'data_exchange',
              payload: {
                trigger: 'continue',
                service: '${form.service}',
                barber: '${form.barber}',
                date: '${form.date}',
                slot: '${form.slot}',
                name: '${form.name}',
              },
            },
          },
        ],
      },
    },
    {
      id: FLOW_SCREENS.confirm,
      title: 'Confirmá tu turno',
      terminal: true,
      data: {
        summary: str('Corte de cabello\nJueves 31/12 a las 17:30\nBarbero: Carlos'),
        service: str('svc-1'),
        barber: str('ANY'),
        slot: str('2026-12-31T20:30:00.000Z'),
        name: str('Juan Pérez'),
      },
      layout: {
        type: 'SingleColumnLayout',
        children: [
          { type: 'TextBody', text: '${data.summary}' },
          {
            type: 'Footer',
            label: 'Confirmar turno',
            'on-click-action': {
              name: 'data_exchange',
              payload: { trigger: 'confirm', service: '${data.service}', barber: '${data.barber}', slot: '${data.slot}', name: '${data.name}' },
            },
          },
        ],
      },
    },
  ],
} as const;
