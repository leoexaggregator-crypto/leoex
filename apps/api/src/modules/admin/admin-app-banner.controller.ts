import { BadRequestException, Body, Controller, Delete, Get, Post, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { AdminSurfaceGuard, AuthGuard, PermissionGuard } from '../../common/guards.js';
import { CurrentUser, RequirePermission } from '../../common/decorators.js';
import { PrismaService } from '../../common/prisma.service.js';
import { assertDocumentUpload, persistUpload, type UploadLike } from '../../common/file-store.js';
import { imageSize } from '../../common/image-size.js';
import type { Principal } from '../identity/authorization.js';
import { BANNER_AUDIENCES, BANNER_SPEC, bannerImageUrl, bannerLink, bannerProblem, readBanner, writeBanner } from './app-banner.js';

class BannerDto {
  /** Multipart fields arrive as text. */
  @IsOptional() @IsIn(['true', 'false']) enabled?: string;
  @IsOptional() @IsIn(BANNER_AUDIENCES as unknown as string[]) audience?: string;
  @IsOptional() @IsString() @MaxLength(300) link?: string;
  @IsOptional() @IsString() @MaxLength(120) alt?: string;
}

/**
 * The home-screen banner. Super Admin only (`admin.manage`): it is seen by
 * every merchant and customer the moment it is saved.
 */
@Controller('v1/admin')
@UseGuards(AuthGuard, AdminSurfaceGuard, PermissionGuard)
export class AdminAppBannerController {
  constructor(private readonly prisma: PrismaService) {}

  private async view() {
    const c = await readBanner(this.prisma);
    return {
      spec: BANNER_SPEC,
      audiences: BANNER_AUDIENCES,
      banner: {
        enabled: c.enabled, audience: c.audience, link: c.link, alt: c.alt,
        image_url: c.fileId ? bannerImageUrl(c.fileId) : null, width: c.width, height: c.height, updated_at: c.updatedAt,
      },
    };
  }

  @Get('app-banner')
  @RequirePermission('admin.manage')
  get() {
    return this.view();
  }

  /** Saves the banner. A new picture is optional — the link, audience and on/off switch can change without one. */
  @Post('app-banner')
  @RequirePermission('admin.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 8 * 1024 * 1024, files: 1 } }))
  async save(@Body() dto: BannerDto, @CurrentUser() p: Principal, @UploadedFile() file?: UploadLike) {
    const before = await readBanner(this.prisma);
    const values: Parameters<typeof writeBanner>[1] = {};

    if (file) {
      assertDocumentUpload(file);
      if (!file.mimetype.startsWith('image/')) throw new BadRequestException({ code: 'UNSUPPORTED_FILE', message: 'Upload a JPG, PNG or WEBP picture' });
      const size = imageSize(file.buffer);
      const problem = bannerProblem(size, file.buffer.length);
      if (problem) throw new BadRequestException({ code: 'BANNER_WRONG_SIZE', message: problem, details: { spec: BANNER_SPEC, got: size } });
      // The public media bucket: served to every phone with no login.
      const stored = await persistUpload('push', file);
      const row = await this.prisma.fileObject.create({
        data: { companyId: 1, bucket: 'push', objectKey: stored.objectKey, filename: stored.filename, mime: stored.mime, sizeBytes: stored.sizeBytes, checksum: stored.checksum, ownerType: 'AppBanner', isPublic: true, uploadedBy: BigInt(p.userId) },
      });
      values.fileId = row.id.toString(); values.width = String(size!.width); values.height = String(size!.height);
    }
    if (dto.link !== undefined) {
      const link = bannerLink(dto.link);
      if (dto.link.trim() && !link) throw new BadRequestException({ code: 'BANNER_LINK', message: 'The link must be an https://leoex.lk page or a wa.me WhatsApp link. Leave it empty for no link.' });
      values.link = link ?? '';
    }
    if (dto.audience !== undefined) values.audience = dto.audience;
    if (dto.alt !== undefined) values.alt = dto.alt.trim();
    if (dto.enabled !== undefined) values.enabled = dto.enabled;
    if ((values.enabled ?? String(before.enabled)) === 'true' && !(values.fileId ?? before.fileId)) {
      throw new BadRequestException({ code: 'BANNER_NO_IMAGE', message: 'Choose a picture before switching the banner on' });
    }

    await writeBanner(this.prisma, values, BigInt(p.userId));
    await this.prisma.auditLog.create({
      data: { companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','), entityType: 'AppBanner', entityId: 'hero', action: 'app_banner.saved', newValue: values as never },
    });
    return this.view();
  }

  /** Takes the banner off every app. The picture stays on file. */
  @Delete('app-banner')
  @RequirePermission('admin.manage')
  async remove(@CurrentUser() p: Principal) {
    await writeBanner(this.prisma, { enabled: 'false' }, BigInt(p.userId));
    await this.prisma.auditLog.create({
      data: { companyId: 1, actorUserId: BigInt(p.userId), actorRole: p.roleSlugs.join(','), entityType: 'AppBanner', entityId: 'hero', action: 'app_banner.removed' },
    });
    return this.view();
  }
}
