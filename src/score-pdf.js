// Pack canvas JPEGs into an A4 landscape document. JPEG data stays in Blob
// parts so the whole concert does not have to fit in a JS string or array.
const encode = text => new TextEncoder().encode(text)

function jpeg(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(data => {
      if (data?.type === 'image/jpeg') resolve(data)
      else reject(new Error('浏览器无法导出乐谱图像，请关闭其他标签页后重试。'))
    }, 'image/jpeg', 0.96)
  })
}

export async function makePDF(count, drawPage, progress, signal) {
  const parts = [], positions = []
  let offset = 0
  function add(item) {
    const data = typeof item === 'string' ? encode(item) : item
    parts.push(data)
    offset += data.size ?? data.byteLength
  }
  function object(id, content, stream) {
    positions[id] = offset
    add(id + ' 0 obj\n<< ' + content)
    if (stream) {
      add(' /Length ' + (stream.size ?? stream.byteLength) + ' >>\nstream\n')
      add(stream)
      add('\nendstream\n')
    } else {
      add(' >>\n')
    }
    add('endobj\n')
  }

  add('%PDF-1.4\n%âãÏÓ\n')
  object(1, '/Type /Catalog /Pages 2 0 R')
  const ids = Array.from({ length: count }, (_, i) => (3 + i * 3) + ' 0 R')
  object(2, '/Type /Pages /Count ' + count + ' /Kids [' + ids.join(' ') + ']')
  const page = document.createElement('canvas')
  try {
    for (let i = 0; i < count; i++) {
      signal?.throwIfAborted()
      drawPage(page, i, 1.6)
      const image = await jpeg(page)
      const id = i * 3 + 3
      object(id, '/Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Contents '
        + (id + 1) + ' 0 R /Resources << /XObject << /PageImage ' + (id + 2) + ' 0 R >> >>')
      object(id + 1, '', encode('q 842 0 0 595 0 0 cm /PageImage Do Q'))
      object(id + 2, '/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8'
        + ' /Filter /DCTDecode /Width ' + page.width + ' /Height ' + page.height, image)
      progress?.((i + 1) / count)
    }
  } finally {
    page.width = page.height = 0
  }
  signal?.throwIfAborted()
  const xref = offset
  add('xref\n0 ' + positions.length + '\n0000000000 65535 f \n')
  for (const pos of positions.slice(1)) add(String(pos).padStart(10, '0') + ' 00000 n \n')
  add('trailer\n<< /Size ' + positions.length + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n')
  return new Blob(parts, { type: 'application/pdf' })
}
