import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma/prisma.service';

// Global because nearly every feature module persists data; importing it everywhere adds noise
// without improving dependency clarity.
@Global()
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class DatabaseModule {}
