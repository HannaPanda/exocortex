import { EmbeddingIndexesSection } from '@/components/admin/embedding-indexes';
import { ModelTable } from '@/components/admin/model-table';
import { SpeechServerKeySection } from '@/components/admin/speech-server-key';

export default function AdminAiModelsPage() {
  return (
    <div className="flex flex-col gap-10">
      <ModelTable />
      <EmbeddingIndexesSection />
      <SpeechServerKeySection />
    </div>
  );
}
