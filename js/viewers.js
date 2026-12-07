export async function renderDoc(container, doc, blob) {
  if (doc.type === 'pdf') return renderPDF(container, blob);
  if (doc.type === 'docx') return renderDOCX(container, blob);
  if (doc.type === 'image') return renderImage(container, blob);
  throw new Error('Nepodprt tip dokumenta.');
}

async function renderPDF(container, blob) {
  const pdfjs = await import('../vendor/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = './vendor/pdf.worker.min.mjs';
  const data = await blob.arrayBuffer();
  const pdf = await pdfjs.getDocument({ data }).promise;
  container.className = 'doc-content pdf-view';
  container.innerHTML = '';

  const info = document.createElement('div');
  info.className = 'pdf-meta';
  info.textContent = `${pdf.numPages} ${pdf.numPages === 1 ? 'stran' : 'strani'}`;
  container.appendChild(info);

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const targetW = Math.min(container.clientWidth - 24, 900);
    const scale = targetW / base.width;
    const viewport = page.getViewport({ scale: scale * (window.devicePixelRatio || 1) });
    const wrap = document.createElement('div');
    wrap.className = 'pdf-page';
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    canvas.style.width = (base.width * scale) + 'px';
    wrap.appendChild(canvas);
    container.appendChild(wrap);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  }
}

async function renderDOCX(container, blob) {
  if (!window.mammoth) throw new Error('Mammoth ni naložen.');
  const arrayBuffer = await blob.arrayBuffer();
  const result = await window.mammoth.convertToHtml({ arrayBuffer });
  container.className = 'doc-content docx-view';
  container.innerHTML = `<div class="docx-doc">${result.value}</div>`;
}

async function renderImage(container, blob) {
  const url = URL.createObjectURL(blob);
  container.className = 'doc-content image-view';
  const img = document.createElement('img');
  img.src = url;
  img.alt = 'Slika';
  container.appendChild(img);
}
