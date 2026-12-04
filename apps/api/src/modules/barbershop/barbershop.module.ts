import { Module } from '@nestjs/common';
import { BarbershopController } from './barbershop.controller.js';
import { BarbershopService } from './barbershop.service.js';

@Module({
  controllers: [BarbershopController],
  providers: [BarbershopService],
  exports: [BarbershopService],
})
export class BarbershopModule {}
