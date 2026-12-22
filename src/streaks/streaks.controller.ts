
import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '@modules/auth/guards/jwt-auth.guard';
import { StreaksService } from './streaks.service';

interface AuthenticatedUser {
  id?: string;
  userId?: string;
  sub?: string;
}

interface AuthenticatedRequest extends Request {
  user: AuthenticatedUser;
}

@ApiTags('Streaks')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller(['users/me/streak', 'streaks'])
export class StreaksController {
  constructor(private readonly streaksService: StreaksService) {}

  /**
   * Resolves the authenticated user's ID from the available JWT payload fields.
   *
   * @param req - The authenticated HTTP request.
   * @returns The authenticated user's identifier.
   */
  private getUserId(req: AuthenticatedRequest): string | undefined {
    return req.user?.id ?? req.user?.userId ?? req.user?.sub;
  }

  @Get()
  @ApiOperation({
    summary: 'Get current streak for the authenticated user',
  })
  @ApiResponse({
    status: 200,
    description: 'Current streak retrieved successfully',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getCurrentStreak(@Req() req: AuthenticatedRequest) {
    const userId = this.getUserId(req);

    return this.streaksService.getCurrentStreak(userId);
  }

  @Get('me')
  @ApiOperation({ summary: 'Get my streak summary' })
  @ApiResponse({
    status: 200,
    description: 'Streak summary retrieved successfully',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getMyStreak(@Req() req: AuthenticatedRequest) {
    const userId = this.getUserId(req);
    const streak = await this.streaksService.getCurrentStreak(userId);

    return {
      currentStreak: streak.currentStreak,
      longestStreak: streak.longestStreak,
      lastActivityDate: streak.lastCompletedDate,
    };
  }

  @Get('history')
  @ApiOperation({
    summary: 'Get streak history for the authenticated user',
  })
  @ApiResponse({
    status: 200,
    description: 'Streak history retrieved successfully',
  })
  @ApiResponse({ status: 401, description: 'Unauthorized' })
  async getHistory(@Req() req: AuthenticatedRequest) {
    const userId = this.getUserId(req);

    return this.streaksService.getStreakHistory(userId);
  }
}
