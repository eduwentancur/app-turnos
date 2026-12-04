import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { AuthUser } from '../auth/auth.types.js';
import { BarbersService, type BarberResponse } from './barbers.service.js';
import {
  createBarberSchema,
  listBarbersQuerySchema,
  updateBarberSchema,
  type CreateBarberInput,
  type ListBarbersQuery,
  type UpdateBarberInput,
} from './barbers.schemas.js';

export type { BarberResponse };

/** Profesionales del negocio. En la API se llaman "barbers" por compatibilidad. */
@Controller('barbers')
export class BarbersController {
  constructor(private readonly barbers: BarbersService) {}

  @Get()
  list(
    @CurrentUser() user: AuthUser,
    @Query({ schema: listBarbersQuerySchema }) query: ListBarbersQuery,
  ): Promise<BarberResponse[]> {
    return this.barbers.list(user.barbershopId, query);
  }

  @Post()
  @Roles('OWNER')
  create(@CurrentUser() user: AuthUser, @Body({ schema: createBarberSchema }) body: CreateBarberInput): Promise<BarberResponse> {
    return this.barbers.create(user.barbershopId, body);
  }

  @Patch(':id')
  @Roles('OWNER')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body({ schema: updateBarberSchema }) body: UpdateBarberInput,
  ): Promise<BarberResponse> {
    return this.barbers.update(user.barbershopId, id, body);
  }

  @Delete(':id')
  @Roles('OWNER')
  @HttpCode(204)
  remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    return this.barbers.remove(user.barbershopId, id);
  }
}
