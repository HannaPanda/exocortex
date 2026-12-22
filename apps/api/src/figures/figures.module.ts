import { Module } from '@nestjs/common';

import { FiguresController } from './figures.controller';

/** Interactive figures (issue #424): one check, no state. */
@Module({ controllers: [FiguresController] })
export class FiguresModule {}
