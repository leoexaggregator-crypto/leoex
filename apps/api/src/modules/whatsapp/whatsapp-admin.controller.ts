/**
 * Staff side of the WhatsApp bridge: is it connected, what has it sent, and a
 * message typed by hand.
 *
 * Separate from the integration controller because this surface is people with
 * sessions and permissions, and the other is one server with a shared token.
 */
import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { RequirePermission } from '../../common/decorators.js';
import { WhatsAppService } from './whatsapp.service.js';

class SendMessageDto {
  @IsString() @MinLength(1) @MaxLength(1000) message!: string;
  /** The parcel to message about. The number is taken from it, never typed. */
  @IsOptional() @IsString() @MaxLength(40) tracking_number?: string;
}

@Controller('v1/admin/whatsapp')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class WhatsAppAdminController {
  constructor(private readonly whatsapp: WhatsAppService) {}

  /**
   * For the status indicator. Cached for a minute inside the service: the
   * WhatsApp service shares one 60-per-minute budget across every endpoint,
   * and a dashboard polling it must not eat the notifications' share of it.
   */
  @Get('health')
  @RequirePermission('shipment.read')
  health() {
    return this.whatsapp.healthSnapshot();
  }

  /** The dispatch log — what we told the service about which parcel, and what it said. */
  @Get('dispatches')
  @RequirePermission('shipment.read')
  dispatches(@Query('tracking_number') trackingNumber?: string) {
    return this.whatsapp.recentDispatches(trackingNumber ?? null);
  }

  /**
   * "Message this customer".
   *
   * Gated on `ticket.manage` — talking to a customer is the support desk's job,
   * and it is the key the support roles already hold.
   */
  @Post('message')
  @RequirePermission('ticket.manage')
  async message(@Body() dto: SendMessageDto) {
    const result = await this.whatsapp.sendMessage({
      message: dto.message,
      trackingNumber: dto.tracking_number ?? null,
    });
    return {
      sent: result.ok,
      message_id: result.messageId,
      skipped: result.skipped,
      error: result.error,
    };
  }
}
