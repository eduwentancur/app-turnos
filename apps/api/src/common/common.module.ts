import { Global, Module } from '@nestjs/common';
import { TokenCipher } from './token-cipher.js';
import { WhatsappUsageService } from './whatsapp-usage.js';

/** Servicios compartidos por todos los módulos. */
@Global()
@Module({ providers: [TokenCipher, WhatsappUsageService], exports: [TokenCipher, WhatsappUsageService] })
export class CommonModule {}
