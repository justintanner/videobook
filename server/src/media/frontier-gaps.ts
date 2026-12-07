export const FRONTIER_CATALOG_GAPS: Readonly<Record<string, string>> = {
  "fal:openai.gptImage2p5.sunburst.textToImage": "This exact endpoint is not in the Videobook catalog.",
  "fal:openai.gptImage2p5.flare.textToImage": "This exact endpoint is not in the Videobook catalog.",
  "kie:gpt-image-2-text-to-image": "This exact endpoint is not in the Videobook catalog.",
  "fal:openai.gptImage2p5.sunburst.edit": "This exact endpoint is not in the Videobook catalog.",
  "fal:openai.gptImage2p5.flare.edit": "This exact endpoint is not in the Videobook catalog.",
  "kie:bytedance/seedance-2": "This exact endpoint is not in the Videobook catalog.",
  "kie:google/gemini-omni-flash-1-1": "Kie serves the newer Gemini Omni 1.2 Flash as kie:google/gemini-omni-flash-1-2; Gemini Omni 1.1 edits are catalogued on fal and WaveSpeed.",
  "kie:wan/2-7-videoedit": "This exact endpoint is not in the Videobook catalog.",
  "alibaba:wan2.7-videoedit": "This exact endpoint is not in the Videobook catalog.",
  "wavespeed:api.v3.kwaivgi.klingImageV4p0.imageSet": "Every image-set request returns 2 to 10 images, and a Videobook generation keeps one image, so the set is not offered until a generation can keep several.",
};
