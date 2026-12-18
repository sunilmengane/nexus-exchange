// story: C8-02 · 11 §3 DELETE /customer/cards/{id}
import { deleteSavedCard } from '../../../../lib/api/cards-source';

export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return deleteSavedCard((await params).id);
}
