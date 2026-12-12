import { useEffect, useRef, useState } from 'react';

async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  return pdfjs;
}

function dataUrlToBytes(dataUrl) {
  const raw = String(dataUrl || '');
  const comma = raw.indexOf(',');
  const b64 = comma >= 0 ? raw.slice(comma + 1) : raw;
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function lessonTextFromFile(file) {
  const raw = String(file?.dataUrl || '');
  if (!raw) return '';
  if (raw.startsWith('data:')) {
    const comma = raw.indexOf(',');
    const payload = comma >= 0 ? raw.slice(comma + 1) : raw;
    try {
      return decodeURIComponent(escape(atob(payload)));
    } catch {
      try {
        return atob(payload);
      } catch {
        return payload;
      }
    }
  }
  return raw;
}

export function LessonTextReader({ file, alreadyRead, onReachedEnd }) {
  const scrollerRef = useRef(null);
  const marked = useRef(Boolean(alreadyRead));
  const text = lessonTextFromFile(file);

  useEffect(() => {
    marked.current = Boolean(alreadyRead);
  }, [alreadyRead, file?.id]);

  const checkEnd = () => {
    const el = scrollerRef.current;
    if (!el || marked.current) return;
    const reached = el.scrollHeight <= el.clientHeight + 8 || el.scrollTop + el.clientHeight >= el.scrollHeight - 24;
    if (reached) {
      marked.current = true;
      onReachedEnd?.();
    }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => checkEnd(), 60);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file?.id, text]);

  return (
    <div
      ref={scrollerRef}
      onScroll={checkEnd}
      className="max-h-[62vh] overflow-y-auto rounded-xl border border-border bg-white px-5 py-5"
    >
      <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-ink-muted mb-3">{file?.name || 'Lesson notes'}</p>
      <div className="whitespace-pre-wrap text-[15px] leading-7 text-ink">{text || 'This note is empty.'}</div>
      <p className="mt-5 text-center text-xs text-ink-muted">
        {alreadyRead || marked.current ? 'End of notes reached.' : 'Scroll to the end of these notes to continue.'}
      </p>
    </div>
  );
}

export default function LessonPdfReader({ file, alreadyRead, onReachedEnd }) {
  const scrollerRef = useRef(null);
  const [pages, setPages] = useState([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const marked = useRef(Boolean(alreadyRead));

  useEffect(() => {
    marked.current = Boolean(alreadyRead);
  }, [alreadyRead, file?.id]);

  useEffect(() => {
    let cancelled = false;
    const urls = [];
    setLoading(true);
    setError('');
    setPages([]);
    setText('');

    (async () => {
      try {
        const pdfjs = await loadPdfJs();
        const doc = await pdfjs.getDocument({ data: dataUrlToBytes(file.dataUrl) }).promise;
        const nextPages = [];
        const textParts = [];
        for (let n = 1; n <= doc.numPages; n += 1) {
          const page = await doc.getPage(n);
          const viewport = page.getViewport({ scale: 1.35 });
          const canvas = document.createElement('canvas');
          canvas.width = viewport.width;
          canvas.height = viewport.height;
          await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
          const url = canvas.toDataURL('image/png');
          urls.push(url);
          nextPages.push({ n, url, width: viewport.width, height: viewport.height });
          const content = await page.getTextContent();
          const line = (content.items || [])
            .map((item) => item.str)
            .filter(Boolean)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (line) textParts.push(line);
        }
        if (cancelled) return;
        setPages(nextPages);
        setText(textParts.join('\n\n'));
      } catch (err) {
        if (!cancelled) setError(err.message || 'This PDF could not be opened.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file?.id, file?.dataUrl]);

  const checkEnd = () => {
    const el = scrollerRef.current;
    if (!el || marked.current) return;
    const reached = el.scrollTop + el.clientHeight >= el.scrollHeight - 28;
    if (reached) {
      marked.current = true;
      onReachedEnd?.();
    }
  };

  useEffect(() => {
    if (loading || error) return undefined;
    const timer = window.setTimeout(() => checkEnd(), 80);
    return () => window.clearTimeout(timer);
    // checkEnd reads the latest scroller after pages paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, pages.length, text]);

  return (
    <div className="space-y-3">
      <div
        ref={scrollerRef}
        onScroll={checkEnd}
        className="max-h-[72vh] overflow-y-auto rounded-xl border border-border bg-[#f4f1ea] px-3 py-4 sm:px-6"
      >
        {loading ? <p className="text-sm text-ink-secondary py-10 text-center">Opening lesson PDF…</p> : null}
        {error ? <p className="text-sm text-critical py-6">{error}</p> : null}
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
          {pages.map((page) => (
            <figure key={page.n} className="overflow-hidden rounded-md bg-white shadow-sm ring-1 ring-black/5">
              <img src={page.url} alt={`Page ${page.n}`} className="block w-full h-auto" />
            </figure>
          ))}
        </div>
        {text ? (
          <article className="mx-auto mt-5 w-full max-w-3xl rounded-lg border border-border bg-white px-5 py-4">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-muted mb-2">Lesson text</p>
            <div className="whitespace-pre-wrap text-[15px] leading-7 text-ink">{text}</div>
          </article>
        ) : null}
        {!loading && !error ? (
          <p className="mx-auto mt-4 max-w-3xl text-center text-xs text-ink-muted">
            {alreadyRead || marked.current
              ? 'End of lesson reached.'
              : 'Scroll through every page. The read confirmation appears at the end.'}
          </p>
        ) : null}
      </div>
    </div>
  );
}
