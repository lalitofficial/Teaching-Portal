export type RenderedPage = {
  dataUrl: string;
  width: number;
  height: number;
};

export async function loadPdfDocument(data: ArrayBuffer) {
  let pdfjsLib: any;
  try {
    pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch (error) {
    pdfjsLib = await import(
      /* webpackIgnore: true */
      "https://unpkg.com/pdfjs-dist@4.8.69/legacy/build/pdf.min.mjs"
    );
  }

  const version =
    typeof pdfjsLib?.version === "string" ? pdfjsLib.version : "4.8.69";
  pdfjsLib.GlobalWorkerOptions.workerSrc = `https://unpkg.com/pdfjs-dist@${version}/legacy/build/pdf.worker.min.mjs`;

  return pdfjsLib.getDocument({
    data,
    disableWorker: true,
    useWorkerFetch: false,
  }).promise;
}

export async function renderPdfPage(
  page: any,
  targetWidth: number
): Promise<RenderedPage> {
  const viewport = page.getViewport({ scale: 1 });
  const scale = targetWidth / viewport.width;
  const scaledViewport = page.getViewport({ scale });

  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(scaledViewport.width);
  canvas.height = Math.floor(scaledViewport.height);

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) {
    throw new Error("Canvas context not available");
  }

  await page.render({ canvasContext: ctx, viewport: scaledViewport }).promise;

  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: canvas.width,
    height: canvas.height,
  };
}
