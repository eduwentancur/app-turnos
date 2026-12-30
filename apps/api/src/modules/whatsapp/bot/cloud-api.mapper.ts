import type { IncomingMessage, OutgoingMessage } from './messages.js';

/**
 * Traducción entre el modelo interno y el formato de la WhatsApp Cloud API de Meta.
 * Se usa al enviar (POST /{phone-number-id}/messages) y al recibir webhooks.
 */

/**
 * Número de destino en el formato que acepta la Cloud API.
 * Particularidad de Argentina (y México): WhatsApp informa los celulares entrantes con el
 * prefijo de móvil (549… / 521…), pero para enviarles hay que usar el número sin ese dígito
 * (54… / 52…). Con el 9 los envíos pueden fallar con el error 131030 ("not in allowed list").
 */
export function toWhatsappRecipient(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('549') && digits.length === 13) return `54${digits.slice(3)}`;
  if (digits.startsWith('521') && digits.length === 13) return `52${digits.slice(3)}`;
  return digits;
}

export function toCloudApiPayload(to: string, message: OutgoingMessage): Record<string, unknown> {
  const base = { messaging_product: 'whatsapp', recipient_type: 'individual', to: toWhatsappRecipient(to) };
  switch (message.type) {
    case 'text':
      return { ...base, type: 'text', text: { body: message.text, preview_url: true } };
    case 'buttons':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: message.body },
          ...(message.footer ? { footer: { text: message.footer } } : {}),
          action: {
            buttons: message.buttons.map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title } })),
          },
        },
      };
    case 'list':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: { text: message.body },
          ...(message.footer ? { footer: { text: message.footer } } : {}),
          action: { button: message.button, sections: message.sections },
        },
      };
    case 'flow':
      return {
        ...base,
        type: 'interactive',
        interactive: {
          type: 'flow',
          body: { text: message.body },
          ...(message.footer ? { footer: { text: message.footer } } : {}),
          action: {
            name: 'flow',
            parameters: {
              flow_message_version: '3',
              flow_id: message.flowId,
              flow_token: message.flowToken,
              flow_cta: message.cta,
              // La primera pantalla la arma nuestro servidor (acción INIT del endpoint)
              flow_action: 'data_exchange',
              ...(message.draft ? { mode: 'draft' } : {}),
            },
          },
        },
      };
  }
}

/** Mensaje entrante tal como llega dentro de un webhook de Meta (subset que usamos). */
export interface CloudApiInboundMessage {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  text?: { body: string };
  interactive?: {
    type: 'button_reply' | 'list_reply' | 'nfm_reply';
    button_reply?: { id: string; title: string };
    list_reply?: { id: string; title: string; description?: string };
    /** Respuesta de un formulario de WhatsApp Flows al terminarlo */
    nfm_reply?: { name?: string; body?: string; response_json: string };
  };
  button?: { payload: string; text: string };
  audio?: { id: string; mime_type?: string; voice?: boolean };
}

/**
 * Convierte un mensaje del webhook al modelo interno.
 * Devuelve null para tipos que el bot no maneja (audio, imagen, ubicación...).
 */
export function fromCloudApiMessage(msg: CloudApiInboundMessage): IncomingMessage | null {
  if (msg.type === 'text' && msg.text) return { type: 'text', text: msg.text.body };
  if (msg.type === 'interactive' && msg.interactive?.type === 'nfm_reply') {
    // El formulario de reserva devuelve el turno creado (ver flows/booking-flow.service.ts)
    const appointmentId = parseFlowResponse(msg.interactive.nfm_reply?.response_json)?.appointment_id;
    return typeof appointmentId === 'string' ? { type: 'reply', id: `FLOW_DONE:${appointmentId}` } : null;
  }
  if (msg.type === 'interactive' && msg.interactive) {
    const reply = msg.interactive.button_reply ?? msg.interactive.list_reply;
    return reply ? { type: 'reply', id: reply.id, title: reply.title } : null;
  }
  // Botones de plantillas (ej. recordatorios con "Confirmo asistencia")
  if (msg.type === 'button' && msg.button) return { type: 'reply', id: msg.button.payload, title: msg.button.text };
  return null;
}

function parseFlowResponse(json: string | undefined): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
