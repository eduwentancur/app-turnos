import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import { PlatformAdmin } from '../auth/decorators/platform.decorator.js';
import { PlatformService } from './platform.service.js';
import {
  bookingFlowSchema,
  type BookingFlowInput,
  connectWhatsappSchema,
  createBusinessSchema,
  registerPaymentSchema,
  updateBusinessSchema,
  type ConnectWhatsappInput,
  type CreateBusinessInput,
  type RegisterPaymentInput,
  type UpdateBusinessInput,
} from './platform.schemas.js';
import type { BusinessDetail, BusinessSummary, PlatformSummary } from './platform.types.js';

const id = () => new ParseUUIDPipe();

/** Panel de superadmin de Turnito. Solo usuarios con isPlatformAdmin. */
@Controller('platform')
@PlatformAdmin()
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('summary')
  summary(): Promise<PlatformSummary> {
    return this.platform.summary();
  }

  @Get('businesses')
  list(): Promise<BusinessSummary[]> {
    return this.platform.list();
  }

  @Post('businesses')
  create(@Body({ schema: createBusinessSchema }) body: CreateBusinessInput) {
    return this.platform.create(body);
  }

  @Get('businesses/:id')
  detail(@Param('id', id()) businessId: string): Promise<BusinessDetail> {
    return this.platform.detail(businessId);
  }

  @Patch('businesses/:id')
  update(@Param('id', id()) businessId: string, @Body({ schema: updateBusinessSchema }) body: UpdateBusinessInput): Promise<BusinessDetail> {
    return this.platform.update(businessId, body);
  }

  @Post('businesses/:id/suspend')
  @HttpCode(200)
  suspend(@Param('id', id()) businessId: string): Promise<BusinessDetail> {
    return this.platform.suspend(businessId);
  }

  @Post('businesses/:id/activate')
  @HttpCode(200)
  activate(@Param('id', id()) businessId: string): Promise<BusinessDetail> {
    return this.platform.activate(businessId);
  }

  @Post('businesses/:id/payments')
  registerPayment(
    @Param('id', id()) businessId: string,
    @Body({ schema: registerPaymentSchema }) body: RegisterPaymentInput,
  ): Promise<BusinessDetail> {
    return this.platform.registerPayment(businessId, body);
  }

  @Put('businesses/:id/whatsapp')
  connectWhatsapp(
    @Param('id', id()) businessId: string,
    @Body({ schema: connectWhatsappSchema }) body: ConnectWhatsappInput,
  ): Promise<BusinessDetail> {
    return this.platform.connectWhatsapp(businessId, body);
  }

  @Put('businesses/:id/whatsapp/flow')
  setBookingFlow(@Param('id', id()) businessId: string, @Body({ schema: bookingFlowSchema }) body: BookingFlowInput): Promise<BusinessDetail> {
    return this.platform.setBookingFlow(businessId, body);
  }

  @Delete('businesses/:id/whatsapp')
  disconnectWhatsapp(@Param('id', id()) businessId: string): Promise<BusinessDetail> {
    return this.platform.disconnectWhatsapp(businessId);
  }

  @Post('businesses/:id/owner/reset-password')
  @HttpCode(200)
  resetOwnerPassword(@Param('id', id()) businessId: string): Promise<{ email: string; password: string }> {
    return this.platform.resetOwnerPassword(businessId);
  }
}
