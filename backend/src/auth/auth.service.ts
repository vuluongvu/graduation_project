import { Injectable, UnauthorizedException } from '@nestjs/common';
import { UsersService } from '../users/users.service.js';
import { JwtService } from '@nestjs/jwt';
import { RegisterDto } from './dto/register.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { comparePassword } from '../common/utils/hash.util.js';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import type { User } from '../users/entities/user.entity.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';

export const refreshSeconds = 7 * 24 * 60 * 60;

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly config: ConfigService,
  ) {}

  // function: register user account
  async register(dto: RegisterDto) {
    const user = await this.usersService.register(dto);
    return this.issueTokens(user);
  }

  // function: login account
  async login(dto: LoginDto) {
    const user = await this.usersService.findByUsernameWithPassword(
      dto.username,
    ); // find account

    if (!user) {
      throw new UnauthorizedException('Invalid username or password');
    }

    const isMatch = await comparePassword(dto.password, user.password); // check password

    if (!isMatch) {
      throw new UnauthorizedException('Invalid username or password');
    }

    return this.issueTokens(user);
  }

  private async issueTokens(user: User, previous?: string) {
    const { id, username, role } = user;
    const accessToken = await this.jwtService.signAsync({
      sub: id,
      username,
      role,
    });
    const refreshToken = await this.jwtService.signAsync(
      { sub: id, jti: randomUUID() },
      {
        secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
        expiresIn: refreshSeconds,
      },
    );
    // Only one concurrent refresh can replace the current hash.
    if (
      !(await this.usersService.setRefreshToken(
        id,
        tokenHash(refreshToken),
        previous,
      ))
    ) {
      throw new UnauthorizedException();
    }
    return { accessToken, refreshToken, userId: id };
  }

  private async verifyRefresh(token: string) {
    try {
      const payload = await this.jwtService.verifyAsync<{ sub: number }>(
        token,
        {
          secret: this.config.getOrThrow<string>('JWT_REFRESH_SECRET'),
          algorithms: ['HS256'],
        },
      );
      return payload.sub;
    } catch {
      throw new UnauthorizedException();
    }
  }

  async refresh(token: string) {
    const user = await this.usersService.findById(
      await this.verifyRefresh(token),
    );
    if (!user) throw new UnauthorizedException();
    return this.issueTokens(user, tokenHash(token));
  }

  async logout(token: string) {
    if (!token) return;
    try {
      const id = await this.verifyRefresh(token);
      await this.usersService.setRefreshToken(id, null, tokenHash(token));
    } catch (error) {
      if (!(error instanceof UnauthorizedException)) throw error;
    }
  }

  // function: change password
  async changePassword(userId: number, dto: ChangePasswordDto) {
    return this.usersService.changePassword(userId, dto);
  }
}
