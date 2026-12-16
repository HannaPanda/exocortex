import { Module } from '@nestjs/common';

import { SearchController } from './search.controller';
import {
  keywordSearchAdapterProvider,
  passageSearchProvider,
  searchAdapterProvider,
  SearchService,
} from './search.service';
import { SearchShadowService } from './search-shadow.service';

@Module({
  controllers: [SearchController],
  providers: [
    SearchService,
    SearchShadowService,
    searchAdapterProvider,
    keywordSearchAdapterProvider,
    passageSearchProvider,
  ],
  exports: [
    SearchService,
    searchAdapterProvider,
    keywordSearchAdapterProvider,
    passageSearchProvider,
  ],
})
export class SearchModule {}
