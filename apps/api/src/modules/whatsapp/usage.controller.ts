import { Controller, Get } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { AuthUser } from '../auth/auth.types.js';
import { WhatsappUsageService, type UsageReport } from '../../common/whatsapp-usage.js';

@Controller('whatsapp/usage')
export class UsageController {
  constructor(private readonly usage: WhatsappUsageService) {}

  /** Mensajes que mandó el bot este mes (y los 5 anteriores) con el costo estimado de Meta. */
  @Get()
  get(@CurrentUser() user: AuthUser): Promise<UsageReport> {
    return this.usage.report(user.barbershopId);
  }
}
