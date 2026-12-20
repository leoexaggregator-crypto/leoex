import {
  BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException,
  Param, Patch, Post, Query, UseGuards,
} from '@nestjs/common';
import { IsBoolean, IsInt, IsOptional, IsPositive, IsString, MaxLength, MinLength } from 'class-validator';
import { PartialType } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { STATUS_META, type ShipmentStatus } from '@avc/shared-types';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard, SellerSurfaceGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PageQuery, paged, pageParams, realOnly, dayRange } from '../../common/pagination.js';
import { REAL_SELLER } from '../../common/test-sellers.js';
import { PrismaService } from '../../common/prisma.service.js';
import { canonicalPhone } from '../../common/phone.js';
import { bigIntId, searchTerm } from '../../common/validators.js';
import type { Principal } from '../identity/authorization.js';

/**
 * Customers — the people and shops that hand parcels TO the platform.
 *
 * The list is a seller's own: LEOEX consolidates for merchants who in turn
 * collect from many small senders, and one merchant's customer names must not
 * be readable from another's account. Every query in here is filtered by
 * seller id, never by row id alone.
 *
 * Where a parcel goes is a Recipient, not a Customer. See the Prisma schema.
 */

class CustomerDto {
  @IsString() @MinLength(2) @MaxLength(120) name!: string;
  @IsString() @MinLength(6) @MaxLength(20) phone!: string;
  @IsOptional() @IsString() @MaxLength(20) altPhone?: string;
  @IsOptional() @IsString() @MaxLength(160) email?: string;
  @IsOptional() @IsString() @MaxLength(30) nic?: string;
  @IsOptional() @IsString() @MaxLength(64) code?: string;
  @IsOptional() @IsString() @MaxLength(200) addressLine1?: string;
  @IsOptional() @IsInt() @IsPositive() cityId?: number;
  @IsOptional() @IsString() @MaxLength(500) notes?: string;
}
class CustomerUpdateDto extends PartialType(CustomerDto) {
  @IsOptional() @IsBoolean() blocked?: boolean;
}
class AdminCustomerDto extends CustomerDto {
  @IsInt() @IsPositive() sellerId!: number;
}
class CustomerListQuery extends PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @IsPositive() sellerId?: number;
}

interface CustomerRow {
  id: bigint; name: string; phone: string; altPhone: string | null; email: string | null;
  nic: string | null; code: string | null; addressLine1: string | null; cityId: number | null;
  notes: string | null; blockedAt: Date | null; sellerId: number; createdAt: Date;
}

function shape(c: CustomerRow, extra: Record<string, unknown> = {}) {
  return {
    id: c.id.toString(), seller_id: c.sellerId,
    name: c.name, phone: c.phone, alt_phone: c.altPhone, email: c.email,
    nic: c.nic, code: c.code, address: c.addressLine1, city_id: c.cityId,
    notes: c.notes, blocked: c.blockedAt != null, created_at: c.createdAt,
    ...extra,
  };
}

/**
 * The read and write paths are shared by both surfaces, so a customer created
 * by a seller and one created by staff on their behalf are the same record
 * under the same rules — most importantly one row per phone per seller.
 */
abstract class CustomerStore {
  constructor(protected readonly prisma: PrismaService) {}

  protected async list(sellerId: number | undefined, query: CustomerListQuery) {
    const { skip, take, page, perPage } = pageParams(query);
    const term = searchTerm(query.q);
    const days = dayRange(query); // date added
    const where = {
      companyId: 1,
      ...(sellerId != null ? { sellerId } : {}),
      ...(realOnly(query) ? { seller: REAL_SELLER } : {}),
      ...(days ? { createdAt: days } : {}),
      ...(term ? {
        OR: [
          { phone: { contains: term } },
          { altPhone: { contains: term } },
          { name: { contains: term, mode: 'insensitive' as const } },
          { nic: { contains: term, mode: 'insensitive' as const } },
          { code: { contains: term, mode: 'insensitive' as const } },
        ],
      } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.customer.findMany({
        where, skip, take, orderBy: { name: 'asc' },
        include: {
          city: { select: { name: true } },
          seller: { select: { businessName: true } },
          _count: { select: { orders: true } },
        },
      }),
      this.prisma.customer.count({ where }),
    ]);
    return paged(rows.map((c) => shape(c, {
      city: c.city?.name ?? null, seller: c.seller.businessName, orders: c._count.orders,
    })), total, page, perPage);
  }

  protected async detail(id: string, sellerId: number | undefined) {
    const c = await this.prisma.customer.findFirst({
      where: { id: bigIntId(id), companyId: 1, ...(sellerId != null ? { sellerId } : {}) },
      include: {
        city: { select: { name: true } },
        seller: { select: { id: true, businessName: true } },
        orders: {
          orderBy: { createdAt: 'desc' }, take: 50,
          include: {
            recipient: { select: { name: true, phone: true } },
            shipments: {
              include: {
                trackingNumber: { select: { number: true } },
                courier: { select: { name: true } },
                destAddress: { select: { cityName: true } },
              },
            },
          },
        },
      },
    });
    if (!c) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Customer not found' });
    return shape(c, {
      city: c.city?.name ?? null,
      seller: c.seller.businessName,
      shipments: c.orders.flatMap((o) => o.shipments.map((s) => ({
        tracking_number: s.trackingNumber?.number,
        recipient: o.recipient.name, recipient_phone: o.recipient.phone,
        destination: s.destAddress.cityName,
        courier: s.courier?.name ?? null,
        status: s.status, status_label: STATUS_META[s.status as ShipmentStatus].label,
        cod_minor: s.codAmountMinor.toString(),
        created_at: s.createdAt,
      }))),
    });
  }

  protected async createFor(sellerId: number, dto: CustomerDto, createdBy: bigint) {
    // Canonicalised before it is used as the key, or the same sender typed two
    // ways becomes two rows and the duplicate check never fires.
    const phone = canonicalPhone(dto.phone) ?? dto.phone.trim();
    const clash = await this.prisma.customer.findUnique({
      where: { companyId_sellerId_phone: { companyId: 1, sellerId, phone } },
      select: { id: true, name: true },
    });
    if (clash) {
      throw new BadRequestException({
        code: 'CUSTOMER_EXISTS',
        message: `${clash.name} is already on this list with that phone number`,
        details: { id: clash.id.toString() },
      });
    }
    const c = await this.prisma.customer.create({
      data: {
        companyId: 1, sellerId, createdBy,
        name: dto.name.trim(), phone,
        altPhone: dto.altPhone?.trim() || null,
        email: dto.email?.trim().toLowerCase() || null,
        nic: dto.nic?.trim() || null,
        code: dto.code?.trim() || null,
        addressLine1: dto.addressLine1?.trim() || null,
        cityId: dto.cityId ?? null,
        notes: dto.notes?.trim() || null,
      },
    });
    return shape(c);
  }

  protected async updateFor(id: string, sellerId: number | undefined, dto: CustomerUpdateDto) {
    const existing = await this.prisma.customer.findFirst({
      where: { id: bigIntId(id), companyId: 1, ...(sellerId != null ? { sellerId } : {}) },
      select: { id: true, sellerId: true },
    });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Customer not found' });

    // The phone is the key of the one-row-per-sender rule, so a change has to
    // be checked against the list it is moving within.
    if (dto.phone) {
      dto.phone = canonicalPhone(dto.phone) ?? dto.phone.trim();
      const clash = await this.prisma.customer.findUnique({
        where: { companyId_sellerId_phone: { companyId: 1, sellerId: existing.sellerId, phone: dto.phone.trim() } },
        select: { id: true },
      });
      if (clash && clash.id !== existing.id) {
        throw new BadRequestException({ code: 'CUSTOMER_EXISTS', message: 'Another customer on this list already has that phone number' });
      }
    }

    const c = await this.prisma.customer.update({
      where: { id: existing.id },
      data: {
        name: dto.name?.trim(),
        phone: dto.phone?.trim(),
        altPhone: dto.altPhone === undefined ? undefined : (dto.altPhone.trim() || null),
        email: dto.email === undefined ? undefined : (dto.email.trim().toLowerCase() || null),
        nic: dto.nic === undefined ? undefined : (dto.nic.trim() || null),
        code: dto.code === undefined ? undefined : (dto.code.trim() || null),
        addressLine1: dto.addressLine1 === undefined ? undefined : (dto.addressLine1.trim() || null),
        cityId: dto.cityId === undefined ? undefined : (dto.cityId || null),
        notes: dto.notes === undefined ? undefined : (dto.notes.trim() || null),
        blockedAt: dto.blocked === undefined ? undefined : (dto.blocked ? new Date() : null),
      },
    });
    return shape(c);
  }
}

@Controller('v1/seller/customers')
@UseGuards(AuthGuard, SellerSurfaceGuard, PermissionGuard)
export class SellerCustomersController extends CustomerStore {
  constructor(prisma: PrismaService) { super(prisma); }

  private sellerIdOf(principal: Principal): number {
    if (principal.sellerId == null) {
      throw new ForbiddenException({ code: 'NOT_A_SELLER_USER', message: 'This endpoint requires a seller account' });
    }
    return principal.sellerId;
  }

  @Get()
  @RequirePermission('customer.read')
  index(@CurrentUser() p: Principal, @Query() query: CustomerListQuery) {
    return this.list(this.sellerIdOf(p), query);
  }

  @Get(':id')
  @RequirePermission('customer.read')
  show(@CurrentUser() p: Principal, @Param('id') id: string) {
    return this.detail(id, this.sellerIdOf(p));
  }

  @Post()
  @RequirePermission('customer.write')
  create(@CurrentUser() p: Principal, @Body() dto: CustomerDto) {
    return this.createFor(this.sellerIdOf(p), dto, BigInt(p.userId));
  }

  @Patch(':id')
  @RequirePermission('customer.write')
  update(@CurrentUser() p: Principal, @Param('id') id: string, @Body() dto: CustomerUpdateDto) {
    return this.updateFor(id, this.sellerIdOf(p), dto);
  }
}

@Controller('v1/admin/customers')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminCustomersController extends CustomerStore {
  constructor(prisma: PrismaService) { super(prisma); }

  @Get()
  @RequirePermission('customer.read')
  index(@Query() query: CustomerListQuery) {
    return this.list(query.sellerId, query);
  }

  @Get(':id')
  @RequirePermission('customer.read')
  show(@Param('id') id: string) {
    return this.detail(id, undefined);
  }

  @Post()
  @RequirePermission('customer.write')
  async create(@CurrentUser() p: Principal, @Body() dto: AdminCustomerDto) {
    const seller = await this.prisma.seller.findFirst({ where: { id: dto.sellerId, deletedAt: null }, select: { id: true } });
    if (!seller) throw new BadRequestException({ code: 'SELLER_NOT_FOUND', message: 'Seller not found' });
    return this.createFor(dto.sellerId, dto, BigInt(p.userId));
  }

  @Patch(':id')
  @RequirePermission('customer.write')
  update(@Param('id') id: string, @Body() dto: CustomerUpdateDto) {
    return this.updateFor(id, undefined, dto);
  }
}
