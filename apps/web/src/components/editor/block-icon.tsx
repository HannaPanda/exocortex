'use client';

import {
  AtSignIcon,
  AudioLinesIcon,
  BaselineIcon,
  BlocksIcon,
  BoldIcon,
  BookmarkIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CodeIcon,
  Columns2Icon,
  FileTextIcon,
  GlobeIcon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  InfoIcon,
  ItalicIcon,
  LayoutGridIcon,
  LightbulbIcon,
  Link2Icon,
  LinkIcon,
  ListChecksIcon,
  ListFilterIcon,
  ListIcon,
  ListOrderedIcon,
  ListTreeIcon,
  MessageSquarePlusIcon,
  MinusIcon,
  OctagonAlertIcon,
  PaperclipIcon,
  QuoteIcon,
  SigmaIcon,
  SmileIcon,
  StrikethroughIcon,
  SubscriptIcon,
  SuperscriptIcon,
  TableIcon,
  TableOfContentsIcon,
  TriangleAlertIcon,
  TypeIcon,
  UnderlineIcon,
  VideoIcon,
  WorkflowIcon,
} from 'lucide-react';
import * as React from 'react';

import { type BlockIconName } from '@exocortex/editor';

/**
 * Resolves the icon *name* a block catalog entry carries into a component.
 *
 * The catalog lives in `packages/editor`, which must stay renderer-free so the
 * worker and the API can use it headlessly. That is why entries name their icon
 * instead of importing one, and why this mapping lives here.
 */
const BLOCK_ICONS: Readonly<Record<BlockIconName, React.ComponentType<{ className?: string }>>> = {
  Type: TypeIcon,
  Workflow: WorkflowIcon,
  Heading1: Heading1Icon,
  Heading2: Heading2Icon,
  Heading3: Heading3Icon,
  List: ListIcon,
  ListOrdered: ListOrderedIcon,
  ListChecks: ListChecksIcon,
  ListTree: ListTreeIcon,
  Quote: QuoteIcon,
  Code: CodeIcon,
  Minus: MinusIcon,
  Table: TableIcon,
  Image: ImageIcon,
  Paperclip: PaperclipIcon,
  Video: VideoIcon,
  AudioLines: AudioLinesIcon,
  FileText: FileTextIcon,
  Bookmark: BookmarkIcon,
  Globe: GlobeIcon,
  Info: InfoIcon,
  Lightbulb: LightbulbIcon,
  CircleCheck: CircleCheckIcon,
  TriangleAlert: TriangleAlertIcon,
  OctagonAlert: OctagonAlertIcon,
  ChevronRight: ChevronRightIcon,
  Columns2: Columns2Icon,
  Sigma: SigmaIcon,
  TableOfContents: TableOfContentsIcon,
  Link2: Link2Icon,
  AtSign: AtSignIcon,
  Smile: SmileIcon,
  LayoutGrid: LayoutGridIcon,
  ListFilter: ListFilterIcon,
  Blocks: BlocksIcon,
  Bold: BoldIcon,
  Italic: ItalicIcon,
  Underline: UnderlineIcon,
  Strikethrough: StrikethroughIcon,
  Superscript: SuperscriptIcon,
  Subscript: SubscriptIcon,
  Link: LinkIcon,
  Baseline: BaselineIcon,
  MessageSquarePlus: MessageSquarePlusIcon,
};

export function BlockIcon({ name, className }: { name: BlockIconName; className?: string }) {
  const Icon = BLOCK_ICONS[name];
  return <Icon className={className} />;
}
