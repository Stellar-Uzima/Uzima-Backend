
import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Request, Response } from 'express';

import { Role } from '@modules/auth/enums/role.enum';
import {
  DataExportService,
  DataExportRequester,
} from '../services/data-export.service';

interface DownloadUser {
  id?: string;
  sub?: string;
  userId?: string;
  role?: Role;
}

type DownloadRequest = Request & {
  user?: DownloadUser | null;
  apiKey?: {
    scopes?: string[];
  };
};

@ApiTags('users')
@Controller('users/data-export')
export class DataExportDownloadController {
  constructor(
    private readonly dataExportService: DataExportService,
  ) {}

  @Get('download')
  @ApiBearerAuth()
  @ApiOperation({
    summary: 'Download GDPR export (token from email, expires in 24h)',
    description:
      'Downloads a data export using a short-lived token. ' +
      'Authenticated users may download their own exports directly; admins ' +
      'or service accounts with export scopes may download any export. ' +
      'Unauthenticated downloads are permitted only for valid emailed tokens ' +
      'and are written to the compliance audit log. Authentication is optional; ' +
      'the download token itself is the primary authorization.',
  })
  @ApiQuery({
    name: 'token',
    description: 'Download token received via ready-to-download notification',
    required: true,
  })
  @ApiResponse({
    status: 200,
    description: 'Export file returned as attachment',
  })
  @ApiResponse({ status: 400, description: 'Missing token' })
  @ApiResponse({
    status: 403,
    description: 'Not authorized for this export',
  })
  @ApiResponse({
    status: 404,
    description: 'Token invalid or expired',
  })
  async download(
    @Query('token') token: string,
    @Res() res: Response,
    @Req() req: DownloadRequest,
  ): Promise<void> {
    this.validateToken(token);

    const downloader = this.buildDownloader(req);

    const { content, exportId } =
      await this.dataExportService.readExportFile(token, downloader);

    this.sendExportResponse(res, content, exportId);
  }

  private validateToken(token: string): void {
    if (!token) {
      throw new BadRequestException('Download token is required');
    }
  }

  private buildDownloader(
    req: DownloadRequest,
  ): DataExportRequester | undefined {
    const user = req.user;

    const hasAuth = Boolean(
      user?.id || user?.sub || user?.userId,
    );

    if (!hasAuth) {
      return undefined;
    }

    const userId = (user?.id ?? user?.sub ?? user?.userId) as string;
    const apiKey = req.apiKey;

    return {
      kind: apiKey ? 'service' : 'user',
      userId,
      role: user?.role,
      scopes: apiKey?.scopes,
      ipAddress: this.extractIpAddress(req),
      userAgent: req.headers['user-agent'],
      requestId: req.headers['x-request-id'],
    };
  }

  private extractIpAddress(req: DownloadRequest): string | undefined {
    const forwardedFor = req.headers['x-forwarded-for'];

    return (
      req.ip ||
      forwardedFor?.toString().split(',')[0].trim()
    );
  }

  private sendExportResponse(
    res: Response,
    content: string,
    exportId: string,
  ): void {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="uzima-export-${exportId}.json"`,
    );

    res.send(content);
  }
}
