import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Patch,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';
import { AuthService, refreshSeconds } from './auth.service.js';
import { Public } from './decorators/public.decorator.js';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { CurrentUser } from './decorators/current-user.decorator.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly config: ConfigService,
  ) {}

  private get cookieOptions() {
    return {
      path: '/api/v1/auth',
      httpOnly: true,
      secure: this.config
        .getOrThrow<string>('CORS_ORIGIN')
        .startsWith('https://'),
      sameSite: 'strict' as const,
    };
  }

  private checkOrigin(req: Request) {
    if (
      req.headers.origin &&
      req.headers.origin !== this.config.getOrThrow('CORS_ORIGIN')
    ) {
      throw new ForbiddenException();
    }
  }

  private readCookie(req: Request) {
    this.checkOrigin(req);
    if (req.get('X-Requested-With') !== 'XMLHttpRequest')
      throw new ForbiddenException();
    return (
      req.headers.cookie?.match(/(?:^|;\s*)refreshToken=([^;]+)/)?.[1] ?? ''
    );
  }

  private sendTokens(
    res: Response,
    tokens: { accessToken: string; refreshToken: string; userId: number },
  ) {
    res.cookie('refreshToken', tokens.refreshToken, {
      ...this.cookieOptions,
      maxAge: refreshSeconds * 1000,
    });
    res.set('Cache-Control', 'no-store');
    return { accessToken: tokens.accessToken, userId: tokens.userId };
  }

  @Public() // public method
  @Post('register')
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.checkOrigin(req);
    return this.sendTokens(res, await this.authService.register(dto));
  }

  @Public() // public method
  @Post('login')
  async login(
    @Body() dto: LoginDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.checkOrigin(req);
    return this.sendTokens(res, await this.authService.login(dto));
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.sendTokens(
      res,
      await this.authService.refresh(this.readCookie(req)),
    );
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const token = this.readCookie(req);
    res.clearCookie('refreshToken', this.cookieOptions);
    await this.authService.logout(token);
  }

  @Get('me')
  getProfile(@CurrentUser() user: { userId: number; username: string }) {
    return user;
  }

  @Patch('change-password')
  async changePassword(
    @CurrentUser() user: { userId: number },
    @Body() dto: ChangePasswordDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.authService.changePassword(user.userId, dto);
    res.clearCookie('refreshToken', this.cookieOptions);
    return result;
  }
}
