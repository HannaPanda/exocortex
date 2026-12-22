import { Module } from '@nestjs/common';

import { AttachmentsModule } from '../attachments/attachments.module';
import { ContextModule } from '../context/context.module';
import { DocumentsModule } from '../documents/documents.module';
import { RealtimeModule } from '../realtime/realtime.module';
import { SearchModule } from '../search/search.module';

import { AiController } from './ai.controller';
import { AiService } from './ai.service';
import { AiModelResolverService } from './ai-model-resolver.service';
import { PublicAiModelsController } from './ai-models.controller';
import { ChatAttachmentsService } from './chat-attachments.service';
import { ConversationArchiveService } from './conversation-archive.service';
import { ConversationSearchService } from './conversation-search';
import { ConversationSourcesService } from './conversation-sources.service';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';
import { ImageGenerationController } from './image-generation.controller';
import { ImageGenerationService } from './image-generation.service';
import { PageIconSuggestionController } from './page-icon-suggestion.controller';
import { PageIconSuggestionService } from './page-icon-suggestion.service';
import { RunChangesService } from './run-changes.service';
import { RunInspectionService } from './run-inspection.service';
import { RunEventStreamsService } from './run-stream/run-event-streams.service';
import { SearchAnswerController } from './search-answer.controller';
import { SearchAnswerService } from './search-answer.service';
import {
  OwnSpeechController,
  SpeechController,
  SpeechServerKeyController,
} from './speech.controller';
import { createDefaultSpeechEngine, SPEECH_ENGINE_FACTORY, SpeechService } from './speech.service';
import { OwnTranscriptionController, TranscriptionController } from './transcription.controller';
import { TranscriptionService } from './transcription.service';

@Module({
  // `DocumentsModule` so a conversation can be saved as an ordinary page
  // through the same services the editor uses (issue #69, ADR-016).
  // `SearchModule` for the two adapters a pinned saved query is answered with
  // (issue #75); it exports both providers, nothing else is taken from it.
  // `AttachmentsModule` for the upload a chat file goes through (issue #223).
  // `RealtimeModule` to say a chat's questions were overtaken (issue #275).
  // `ContextModule` for the passages a search's short answer reads (issue #298).
  imports: [DocumentsModule, SearchModule, AttachmentsModule, RealtimeModule, ContextModule],
  controllers: [
    AiController,
    PublicAiModelsController,
    ConversationsController,
    PageIconSuggestionController,
    ImageGenerationController,
    SearchAnswerController,
    TranscriptionController,
    OwnTranscriptionController,
    SpeechController,
    OwnSpeechController,
    SpeechServerKeyController,
  ],
  providers: [
    AiService,
    AiModelResolverService,
    ChatAttachmentsService,
    ConversationsService,
    ConversationSearchService,
    ConversationArchiveService,
    ConversationSourcesService,
    RunInspectionService,
    RunChangesService,
    RunEventStreamsService,
    PageIconSuggestionService,
    ImageGenerationService,
    SearchAnswerService,
    TranscriptionService,
    SpeechService,
    { provide: SPEECH_ENGINE_FACTORY, useValue: createDefaultSpeechEngine },
  ],
  exports: [
    AiService,
    AiModelResolverService,
    ConversationsService,
    ConversationArchiveService,
    ConversationSourcesService,
  ],
})
export class AiModule {}
