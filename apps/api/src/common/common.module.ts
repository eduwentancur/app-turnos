import { Global, Module } from '@nestjs/common';
import { TokenCipher } from './token-cipher.js';

/** Servicios compartidos por todos los módulos. */
@Global()
@Module({ providers: [TokenCipher], exports: [TokenCipher] })
export class CommonModule {}
