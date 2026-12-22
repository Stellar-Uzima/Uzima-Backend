
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { SupportService } from './support.service';
import { SupportCaseStatus } from './entities/support-case.entity';

interface AuthenticatedUser {
  id?: string;
}

interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
}

interface CreateSupportCaseDto {
  subject: string;
  description: string;
  category?: string;
  userId?: string;
}

interface UpdateSupportCaseDto {
  status?: SupportCaseStatus;
  category?: string;
}

@Controller('support/cases')
export class SupportController {
  constructor(private readonly supportService: SupportService) {}

  /**
   * Creates a new support case.
   *
   * @param request - The HTTP request containing the authenticated user.
   * @param body - The support case creation details.
   * @returns The newly created support case.
   */
  @Post()
  create(
    @Req() request: AuthenticatedRequest,
    @Body() body: CreateSupportCaseDto,
  ) {
    const userId = request.user?.id ?? body.userId;

    return this.supportService.create(userId, body);
  }

  /**
   * Retrieves support cases with optional status and user filters.
   *
   * @param status - Optional support case status filter.
   * @param userId - Optional user identifier filter.
   * @returns A list of matching support cases.
   */
  @Get()
  list(
    @Query('status') status?: SupportCaseStatus,
    @Query('userId') userId?: string,
  ) {
    return this.supportService.list({ status, userId });
  }

  /**
   * Updates an existing support case.
   *
   * @param id - The support case identifier.
   * @param body - The fields to update.
   * @returns The updated support case.
   */
  @Patch(':id')
  update(
    @Param('id') id: string,
    @Body() body: UpdateSupportCaseDto,
  ) {
    return this.supportService.update(id, body);
  }

  /**
   * Adds a note to an existing support case.
   *
   * @param request - The HTTP request containing the authenticated user.
   * @param id - The support case identifier.
   * @param body - The note content.
   * @returns The result of adding the note.
   */
  @Post(':id/notes')
  addNote(
    @Req() request: AuthenticatedRequest,
    @Param('id') id: string,
    @Body('body') body: string,
  ) {
    return this.supportService.addNote(id, request.user?.id ?? 'system', body);
  }
}
