import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRefreshTokenHash1798000000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query('ALTER TABLE `user` ADD refreshTokenHash CHAR(64) NULL');
  }

  async down(runner: QueryRunner) {
    await runner.dropColumn('user', 'refreshTokenHash');
  }
}
