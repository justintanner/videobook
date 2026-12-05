import { readFile } from "node:fs/promises";
import { createEngineForTest } from "../test-engine-catalog.js";
import { createTestClient } from "../test-client.js";
import { waitForBookQueuesIdleForTests } from "../queue.js";
import { testBudget } from "../test-budget.js";

export async function seedUploadedVideoBook(root: string, videoPath: string) {
  const client = await createTestClient(root);
  try {
    const bookId = createEngineForTest(root).book.get().bookId;
    const data = await readFile(videoPath, "base64");
    const result = await client.callTool({
      name: "upload_file",
      arguments: { book_id: bookId, filename: "original.mp4", data },
    });
    const content = result.content.find((item) => item.type === "text");
    if (result.isError || !content) throw new Error(content?.text ?? "Video upload failed");
    const upload = JSON.parse(content.text) as { assetId: string; processingError?: string };
    if (upload.processingError) throw new Error(upload.processingError);
    await waitForBookQueuesIdleForTests({ budgetMs: testBudget(60_000) });
    return { bookId, assetId: upload.assetId };
  } finally {
    await client.close();
  }
}
