import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Headers,
  ForbiddenException,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { getRequiredSecret } from '@omnigrc/shared';
import { OrganizationControlSignalService } from './organization-control-signal.service';
import { ControlSignalDto } from './dto/control-signal.dto';

@Controller('v1/control-signals')
export class OrganizationControlSignalController {
  constructor(
    private readonly signalService: OrganizationControlSignalService,
  ) {}

  @Post('organization-state')
  @HttpCode(HttpStatus.OK)
  async receiveControlSignal(
    @Body() dto: ControlSignalDto,
    @Headers('x-control-plane-secret') headerSecret: string,
  ) {
    const expectedSecret = getRequiredSecret(
      'CONTROL_PLANE_M2M_SECRET',
      'CONTROL_PLANE_PROVISIONING_SECRET',
    );
    if (!headerSecret || headerSecret !== expectedSecret) {
      throw new ForbiddenException({
        statusCode: 403,
        error: 'Forbidden',
        message: 'M2M authentication failed. Control signal endpoints require an authoritative Control Plane secret.',
        code: 'M2M_SECRET_REQUIRED',
      });
    }
    return this.signalService.processSignal(dto, headerSecret);
  }

  @Get('organization-state/:organizationId')
  async getProjectedState(@Param('organizationId') organizationId: string) {
    return this.signalService.getProjectedState(organizationId);
  }
}
