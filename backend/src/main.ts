import { NestFactory, Reflector } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ClassSerializerInterceptor, ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { ConfigService } from '@nestjs/config';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  // enable global validate pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true, // remove not allowed fields
      forbidNonWhitelisted: true, // wrong filed -> return 400
      transform: true, // convert type (string -> number...)
    }),
  );

  // set global prefix api/v1/...
  app.setGlobalPrefix('api/v1');

  // enable shutdown hooks for graceful shutdown
  app.enableShutdownHooks();

  // use helmet for security headers
  app.use(helmet());

  // enable CORS
  app.enableCors({
    origin: app.get(ConfigService).getOrThrow<string>('CORS_ORIGIN'),
    credentials: true,
  });

  // use global interceptor for class serialization
  app.useGlobalInterceptors(new ClassSerializerInterceptor(app.get(Reflector)));

  // start the application
  await app.listen(process.env.PORT ?? 3000);
}
// start the application
await bootstrap();
