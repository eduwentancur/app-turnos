import { Controller, Headers, Logger, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import type { KeyObject } from 'node:crypto';
import type { Request, Response } from 'express';
import { Public } from '../../auth/decorators/public.decorator.js';
import type { Env } from '../../../config/env.validation.js';
import { isValidSignature } from '../webhook-signature.js';
import { BookingFlowService, FlowClosedError, type FlowRequest } from './booking-flow.service.js';
import {
  decryptFlowRequest,
  encryptFlowResponse,
  FlowEndpointError,
  isEncryptedFlowRequest,
  loadPrivateKey,
} from './flow-crypto.js';

/**
 * Endpoint de WhatsApp Flows (formulario de reserva).
 * Meta manda cada pedido cifrado y firmado; se responde con el JSON cifrado en base64 (texto plano).
 * Códigos que entiende WhatsApp: 421 (no se pudo descifrar), 427 (formulario cerrado, con mensaje),
 * 432 (firma inválida). Tiene que responder en menos de 10 s.
 */
@Public()
@SkipThrottle()
@Controller('whatsapp/flows')
export class FlowsController {
  private readonly logger = new Logger(FlowsController.name);
  private privateKey: KeyObject | null | undefined;

  constructor(
    private readonly flows: BookingFlowService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Post()
  async handle(
    @Req() req: RawBodyRequest<Request>,
    @Res() res: Response,
    @Headers('x-hub-signature-256') signature: string | undefined,
  ): Promise<void> {
    const key = this.key();
    if (!key) {
      this.logger.warn('Pedido de WhatsApp Flows sin WHATSAPP_FLOWS_PRIVATE_KEY configurada');
      res.status(503).send();
      return;
    }
    const secret = this.config.get('WHATSAPP_APP_SECRET', { infer: true });
    if (secret && (!req.rawBody || !isValidSignature(req.rawBody, signature, secret))) {
      this.logger.warn('Pedido de WhatsApp Flows rechazado: firma inválida');
      res.status(432).send();
      return;
    }
    if (!isEncryptedFlowRequest(req.body)) {
      res.status(400).send();
      return;
    }

    let decrypted: ReturnType<typeof decryptFlowRequest<FlowRequest>>;
    try {
      decrypted = decryptFlowRequest<FlowRequest>(req.body, key);
    } catch (error) {
      const status = error instanceof FlowEndpointError ? error.status : 500;
      this.logger.warn(`WhatsApp Flows: ${error instanceof Error ? error.message : String(error)}`);
      res.status(status).send();
      return;
    }

    const { body, aesKey, iv } = decrypted;
    res.type('text/plain');
    try {
      const response = await this.flows.handle(body);
      res.status(200).send(encryptFlowResponse(response, aesKey, iv));
    } catch (error) {
      if (error instanceof FlowClosedError) {
        res.status(427).send(encryptFlowResponse({ error_msg: error.userMessage }, aesKey, iv));
        return;
      }
      const status = error instanceof FlowEndpointError ? error.status : 500;
      this.logger.error(
        `WhatsApp Flows: error en ${body.action}/${body.screen ?? '-'}`,
        error instanceof Error ? error.stack : String(error),
      );
      res.status(status).send();
    }
  }

  private key(): KeyObject | null {
    if (this.privateKey !== undefined) return this.privateKey;
    const raw = this.config.get('WHATSAPP_FLOWS_PRIVATE_KEY', { infer: true });
    try {
      this.privateKey = raw ? loadPrivateKey(raw, this.config.get('WHATSAPP_FLOWS_KEY_PASSPHRASE', { infer: true })) : null;
    } catch (error) {
      this.logger.error(`WHATSAPP_FLOWS_PRIVATE_KEY inválida: ${error instanceof Error ? error.message : String(error)}`);
      this.privateKey = null;
    }
    return this.privateKey;
  }
}
