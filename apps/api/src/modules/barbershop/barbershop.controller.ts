import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../auth/auth.types.js';
import { BarbershopService } from './barbershop.service.js';
import { mutePhoneSchema, updateBarbershopSchema, type MutePhoneInput, type UpdateBarbershopInput } from './barbershop.schemas.js';
import type { BarbershopSettings, MutedPhone } from './barbershop.types.js';

@Controller('barbershop')
export class BarbershopController {
  constructor(private readonly barbershop: BarbershopService) {}

  @Get()
  get(@CurrentUser() user: AuthUser): Promise<BarbershopSettings> {
    return this.barbershop.get(user.barbershopId);
  }

  @Patch()
  @Roles('OWNER')
  update(
    @CurrentUser() user: AuthUser,
    @Body({ schema: updateBarbershopSchema }) body: UpdateBarbershopInput,
  ): Promise<BarbershopSettings> {
    return this.barbershop.update(user.barbershopId, body);
  }

  @Get('muted-phones')
  listMuted(@CurrentUser() user: AuthUser): Promise<MutedPhone[]> {
    return this.barbershop.listMuted(user.barbershopId);
  }

  @Post('muted-phones')
  @Roles('OWNER')
  mute(@CurrentUser() user: AuthUser, @Body({ schema: mutePhoneSchema }) body: MutePhoneInput): Promise<MutedPhone> {
    return this.barbershop.mute(user.barbershopId, body);
  }

  @Delete('muted-phones/:id')
  @Roles('OWNER')
  @HttpCode(204)
  unmute(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    return this.barbershop.unmute(user.barbershopId, id);
  }
}
