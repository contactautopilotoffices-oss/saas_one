'use client';
import { useEffect, useRef, useState } from 'react';
import { Download, Eye, FileText, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from 'lucide-react';
import { parseInline } from '@/frontend/components/hr-assistant/formatAnswer';

function CvPreview({ url }: { url: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = useState<import('pdfjs-dist').PDFDocumentProxy>();
  const [html, setHtml] = useState('');
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | undefined;
    async function load() {
      const response = await fetch(url + '&preview', { signal: controller.signal });
      if (!response.ok) throw Error();
      const data = await response.json();
      if (data.kind === 'html') {
        setHtml(
          data.html.replace(
            '<head>',
            `<head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`,
          ),
        );
        return;
      }
      const pdf = await import('pdfjs-dist');
      if (controller.signal.aborted) return;
      pdf.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
      task = pdf.getDocument({ url: data.url, isEvalSupported: false });
      setDoc(await task.promise);
    }
    load().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => {
      controller.abort();
      void task?.destroy();
    };
  }, [url]);
  useEffect(() => {
    if (!doc) return;
    let cancelled = false;
    let task: import('pdfjs-dist').RenderTask | undefined;
    doc
      .getPage(page)
      .then((p) => {
        const target = canvas.current;
        if (cancelled || !target) return;
        const size = p.getViewport({ scale: 1 });
        const viewport = p.getViewport({ scale: 2100 / Math.max(size.width, size.height) });
        target.width = viewport.width;
        target.height = viewport.height;
        task = p.render({ canvas: target, viewport });
        return task.promise;
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, page]);
  if (failed) return <p role="alert">Preview unavailable. Download the CV to read it.</p>;
  if (html) return <iframe title="CV" sandbox="" srcDoc={html} />;
  if (!doc) return <p role="status">Opening CV…</p>;
  return (
    <>
      <div className="cv-tools">
        {doc.numPages > 1 && (
          <button disabled={page === 1} onClick={() => setPage(page - 1)}>
            Prev
          </button>
        )}
        <span aria-live="polite">
          {page} / {doc.numPages}
        </span>
        {doc.numPages > 1 && (
          <button disabled={page === doc.numPages} onClick={() => setPage(page + 1)}>
            Next
          </button>
        )}
        <button aria-label={zoom ? 'Fit page width' : 'Zoom in'} onClick={() => setZoom(!zoom)}>
          {zoom ? <ZoomOut /> : <ZoomIn />}
        </button>
      </div>
      <div className="cv-page">
        <canvas ref={canvas} style={{ width: zoom ? '200%' : '100%' }} aria-label={'CV page ' + page} />
      </div>
    </>
  );
}

type Props = { id: string; cv?: string; role: string; summary: string | null; jd: string | null };
export default function Documents({ id, cv, role, summary, jd }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [active, setActive] = useState<'CV' | 'JD'>();
  const [full, setFull] = useState(false);
  const base = '/interview-brief/' + id + '/document?';
  const links = { CV: cv ? base + 'cv=' + cv : null, JD: jd || summary ? base + 'type=jd' : null };
  return (
    <article className="brief-docs">
      <h2>Documents</h2>
      <div className="doc-list">
        {(['CV', 'JD'] as const).map((key) => (
          <div key={key}>
            <b>
              <FileText size={18} />
              {key === 'CV' ? 'Candidate CV' : 'Job description'}
            </b>
            {links[key] ? (
              <>
                <button
                  aria-label={'Preview ' + key}
                  onClick={() => {
                    setActive(key);
                    dialog.current?.showModal();
                  }}
                >
                  <Eye size={16} />
                  Preview
                </button>
                <a aria-label={'Download ' + key} title={'Download ' + key} href={links[key]}>
                  <Download size={18} />
                </a>
              </>
            ) : (
              <span>Unavailable</span>
            )}
          </div>
        ))}
      </div>
      <dialog
        ref={dialog}
        aria-label={active + ' preview'}
        className={full ? 'expanded' : ''}
        onClose={() => {
          setActive(undefined);
          setFull(false);
        }}
      >
        {active && (
          <>
            <div className="doc-bar">
              <b>{active} preview</b>
              <a href={links[active]!} aria-label={'Download ' + active} title={'Download ' + active}>
                <Download size={18} />
              </a>
              <button aria-label={full ? 'Restore size' : 'Full screen'} onClick={() => setFull(!full)}>
                {full ? <Minimize2 /> : <Maximize2 />}
              </button>
              <button aria-label="Close preview" onClick={() => dialog.current?.close()}>
                <X />
              </button>
            </div>
            {active === 'CV' ? (
              <CvPreview url={links.CV!} />
            ) : (
              <div className="jd-page">
                <small>Job description</small>
                <h2>{role}</h2>
                {summary && (
                  <>
                    <h3>Role overview</h3>
                    <p>{summary}</p>
                  </>
                )}
                {jd?.split('\n').map((line, i) => {
                  const Tag = /^#{1,6}\s/.test(line) ? 'h3' : 'p';
                  return (
                    <Tag key={i}>
                      {parseInline(line.replace(/^#{1,6}\s+/, '').replace(/^\s*[-*•]\s+/, '• ')).map((r, n) =>
                        r.bold ? <b key={n}>{r.text}</b> : r.italic ? <em key={n}>{r.text}</em> : r.text,
                      )}
                    </Tag>
                  );
                })}
              </div>
            )}
          </>
        )}
      </dialog>
    </article>
  );
}
