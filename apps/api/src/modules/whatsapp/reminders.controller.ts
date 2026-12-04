import { Controller, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { OutgoingMessage } from './bot/messages.js';
import { RemindersService } from './reminders.service.js';

@Controller('whatsapp/reminders')
export class RemindersController {
  constructor(private readonly reminders: RemindersService) {}

  /**
   * Manda ahora el recordatorio de un turno (con botones Confirmo / Cancelar).
   * Con `?simulate=true` no lo envía: lo devuelve y deja la conversación esperando respuesta,
   * para probarlo en el simulador.
   */
  @Post(':appointmentId')
  @HttpCode(200)
  send(
    @CurrentUser() user: AuthUser,
    @Param('appointmentId', new ParseUUIDPipe()) appointmentId: string,
    @Query('simulate') simulate?: string,
  ): Promise<{ delivered: boolean; message: OutgoingMessage }> {
    return this.reminders.sendNow(user.barbershopId, appointmentId, { deliver: simulate !== 'true' });
  }
}
