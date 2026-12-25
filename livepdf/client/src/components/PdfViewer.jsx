import { useState, useRef, useCallback, useEffect } from 'react';
import { Document, Page } from 'react-pdf';
import PdfToolbar from './PdfToolbar';
import usePdfSearch from '../hooks/usePdfSearch';
import DiffOverlay from './DiffOverlay';
import DiffPanel from './DiffPanel';
import useDiff from '../hooks/useDiff';
import WatermarkOverlay from './WatermarkOverlay';
import CommentOverlay from './CommentOverlay';
import RedlineOverlay from './RedlineOverlay';
import { useAuth } from '../context/AuthContext';

// Import react-pdf styles for correct text-layer absolute positioning and overlay
import 'react-pdf/dist/Page/TextLayer.css';

export default function PdfViewer({
  url,
  title,
  allowDownload,
  showWatermark,
  onRetry,
  socket,
  initialDiff,
  token,
  isMobile: isMobileProp,
  comments = [],
  activeCommentId,
  onSelectComment,
  onAddComment,
  showResolved = false,
  allowComments = true,
  currentUserId,
  redlines = [],
  activeProposalId,
  onSelectProposal,
  onAddRedlineProposal,
  onToggleCommentPanel,
  commentCount,
  showCommentPanel,
  onToggleRedlinePanel,
  redlineCount,
  showRedlinePanel,
}) {
  const [newCommentTarget, setNewCommentTarget] = useState(null); // { pageNumber, x, y }
  const [newCommentText, setNewCommentText] = useState('');
  const [selectionTarget, setSelectionTarget] = useState(null); // { pageNumber, x, y, width, height, originalText }
  const [replacementInputText, setReplacementInputText] = useState('');
  const [showReplacementInput, setShowReplacementInput] = useState(false);

  const [numPages, setNumPages] = useState(null);
  const [pageNumber, setPageNumber] = useState(1);
  const [scale, setScale] = useState(1.0);
  const [continuousScroll, setContinuousScroll] = useState(true);
  const [status, setStatus] = useState('loading'); // loading | success | error | empty
  const [containerWidth, setContainerWidth] = useState(null);
  const [pdfDoc, setPdfDoc] = useState(null);
  const [pageDimensions, setPageDimensions] = useState({});

  const { user } = useAuth();
  const viewerEmail = user ? user.email : 'Shared via LivePDF';

  const [showDiffPanel, setShowDiffPanel] = useState(false);
  const [pageHeight, setPageHeight] = useState(792); // default Letter height in pts

  const { changeMap, diffStats, diffReady, summary, summaryLoading, getChangesForPage } = useDiff(socket, initialDiff);

  const containerRef = useRef(null);
  const pageAreaRef = useRef(null);
  const pageRefs = useRef({});
  const isFirstLoad = useRef(true);

  const handleTextMouseUp = (pageNum) => {
    if (!allowComments) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const text = sel.toString().trim();
    if (!text || text.length < 2) return;

    try {
      const range = sel.getRangeAt(0);
      const rangeRect = range.getBoundingClientRect();
      const pageEl = pageRefs.current[pageNum];
      if (!pageEl) return;
      const pageRect = pageEl.getBoundingClientRect();

      const x = (rangeRect.left - pageRect.left) / scale;
      const y = (rangeRect.top - pageRect.top) / scale;
      const width = rangeRect.width / scale;
      const height = rangeRect.height / scale;

      setSelectionTarget({
        pageNumber: pageNum,
        x: Math.max(0, x),
        y: Math.max(0, y),
        width: Math.max(20, width),
        height: Math.max(12, height),
        originalText: text,
      });
      setReplacementInputText(text);
      setShowReplacementInput(false);
    } catch (err) {
      console.error('Error handling text selection:', err);
    }
  };

  const {
    searchQuery,
    setSearchQuery,
    matches,
    currentMatch,
    goToNextMatch,
    goToPrevMatch,
    isSearching
  } = usePdfSearch(pdfDoc);

  // Reset states when the signed URL changes/refreshes
  useEffect(() => {
    setStatus('loading');
    setNumPages(null);
    setPdfDoc(null);
  }, [url]);

  // Track container width for "fit to width" and responsive sizing
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const observer = new ResizeObserver(entries => {
      if (entries[0]) {
        setContainerWidth(entries[0].contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Auto-fit to width on load or container resize
  useEffect(() => {
    if (status === 'success' && containerWidth) {
      const PAGE_NATIVE_WIDTH = 612;
      const padding = (isMobileProp || (containerWidth && containerWidth < 480)) ? 16 : 40;
      const availableWidth = containerWidth - padding;
      const minScale = (isMobileProp || (containerWidth && containerWidth < 480)) ? 0.3 : 0.5;
      setScale(Math.max(minScale, Math.min(2.0, availableWidth / PAGE_NATIVE_WIDTH)));
    }
  }, [status, containerWidth]);

  // Jump to active search match's page and scroll to it
  useEffect(() => {
    if (matches.length > 0 && matches[currentMatch]) {
      const matchPage = matches[currentMatch].pageNumber;
      goToPage(matchPage, true);
    }
  }, [currentMatch, matches]);

  const goToPage = useCallback((n, shouldScroll = true) => {
    if (!numPages || n < 1 || n > numPages) return;
    setPageNumber(n);

    if (shouldScroll && continuousScroll && pageRefs.current[n]) {
      pageRefs.current[n].scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [numPages, continuousScroll]);

  // Keyboard shortcuts
  useEffect(() => {
    function handleKey(e) {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        goToPage(pageNumber + 1, true);
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goToPage(pageNumber - 1, true);
      }
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setScale(s => Math.min(2.0, s + 0.1));
      }
      if (e.key === '-') {
        e.preventDefault();
        setScale(s => Math.max(0.5, s - 0.1));
      }
      if (e.key === '/') {
        e.preventDefault();
        document.getElementById('pdf-search-input')?.focus();
      }
      if (e.key === 'Escape' && document.fullscreenElement) {
        document.exitFullscreen();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [pageNumber, numPages, goToPage]);

  function onLoadSuccess(pdf) {
    setPdfDoc(pdf);
    setNumPages(pdf.numPages);
    
    if (isFirstLoad.current) {
      isFirstLoad.current = false;
      setStatus(pdf.numPages > 0 ? 'success' : 'empty');
    } else {
      setPageNumber(prev => Math.min(prev, pdf.numPages));
      setStatus(pdf.numPages > 0 ? 'success' : 'empty');
    }
  }

  function onLoadError(err) {
    console.error('PDF.js load error:', err);
    setStatus('error');
  }

  function toggleFullscreen() {
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch(err => {
        console.error('Fullscreen API failed:', err);
      });
    } else {
      document.exitFullscreen();
    }
  }

  function fitToWidth() {
    if (!containerWidth) return;
    // Standard PDF page width (points)
    const PAGE_NATIVE_WIDTH = 612;
    // Subtract some padding/margins
    const padding = 40;
    const availableWidth = containerWidth - padding;
    setScale(Math.max(0.5, Math.min(2.0, availableWidth / PAGE_NATIVE_WIDTH)));
  }

  const handleToggleLayout = () => {
    setContinuousScroll(prev => !prev);
    // When switching layout, reset scroll position if page area exists
    if (pageAreaRef.current) {
      pageAreaRef.current.scrollTop = 0;
    }
  };

  // Scroll spy for continuous scroll mode
  const handleScroll = () => {
    if (!continuousScroll || !numPages) return;
    const pageArea = pageAreaRef.current;
    if (!pageArea) return;

    const scrollTop = pageArea.scrollTop;
    let closestPage = 1;
    let minDiff = Infinity;

    for (let p = 1; p <= numPages; p++) {
      const el = pageRefs.current[p];
      if (!el) continue;
      const diff = Math.abs(el.offsetTop - scrollTop - 16); // offset by margin
      if (diff < minDiff) {
        minDiff = diff;
        closestPage = p;
      }
    }

    if (closestPage !== pageNumber) {
      // Set page number without triggering scrollIntoView recursive loops
      setPageNumber(closestPage);
    }
  };

  const isMobile = isMobileProp || (containerWidth && containerWidth < 480);

  // Render individual page with its highlighting overlay
  const renderSinglePage = (pageNum) => {
    const pageMatches = matches.filter(m => m.pageNumber === pageNum);

    return (
      <div
        ref={el => { pageRefs.current[pageNum] = el; }}
        key={pageNum}
        style={styles.pageCard}
      >
        <div
          style={{ position: 'relative', display: 'inline-block', cursor: allowComments ? 'crosshair' : 'default' }}
          onMouseUp={() => handleTextMouseUp(pageNum)}
          onClick={(e) => {
            if (!allowComments) return;
            // Only set comment target if user clicked without selecting text
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim()) return;

            const rect = e.currentTarget.getBoundingClientRect();
            const clickX = (e.clientX - rect.left) / scale;
            const clickY = (e.clientY - rect.top) / scale;
            setNewCommentTarget({ pageNumber: pageNum, x: clickX, y: clickY });
          }}
        >
          <Page
            pageNumber={pageNum}
            scale={scale}
            renderTextLayer={true}
            renderAnnotationLayer={false}
            onRenderSuccess={(page) => {
              setPageHeight(page.height / scale);
              setPageDimensions(prev => ({
                ...prev,
                [pageNum]: { width: page.width, height: page.height }
              }));
            }}
            loading={<div style={styles.pageLoading}>Loading page {pageNum}...</div>}
          />
          {showWatermark && pageDimensions[pageNum] && (
            <WatermarkOverlay
              email={viewerEmail}
              width={pageDimensions[pageNum].width}
              height={pageDimensions[pageNum].height}
            />
          )}

          {/* Phase 10 Inline Comment Markers Overlay */}
          <CommentOverlay
            pageNumber={pageNum}
            comments={comments}
            scale={scale}
            activeCommentId={activeCommentId}
            onSelectComment={onSelectComment}
            currentUserId={currentUserId}
            showResolved={showResolved}
          />

          {/* Phase 10.6 Redline Underlays/Overlays */}
          <RedlineOverlay
            pageNumber={pageNum}
            proposals={redlines}
            scale={scale}
            activeProposalId={activeProposalId}
            onSelectProposal={onSelectProposal}
          />

          {/* Text Selection Redline Action Popover */}
          {selectionTarget && selectionTarget.pageNumber === pageNum && (
            <div
              style={{
                position: 'absolute',
                left: `${selectionTarget.x * scale}px`,
                top: `${(selectionTarget.y + selectionTarget.height) * scale + 6}px`,
                backgroundColor: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                padding: '12px',
                boxShadow: '0 10px 25px -5px rgba(0,0,0,0.25)',
                zIndex: 60,
                width: '280px',
                transform: 'translateX(-20%)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                <span style={{ fontSize: '11px', fontWeight: 700, color: '#0f172a' }}>✍️ Propose Redline</span>
                <button
                  onClick={() => setSelectionTarget(null)}
                  style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: '12px', color: '#64748b' }}
                >
                  ✕
                </button>
              </div>

              <div style={{ fontSize: '10px', color: '#64748b', backgroundColor: '#f1f5f9', padding: '6px', borderRadius: '4px', marginBottom: '8px', fontStyle: 'italic', wordBreak: 'break-word' }}>
                "{selectionTarget.originalText}"
              </div>

              {!showReplacementInput ? (
                <div style={{ display: 'flex', gap: '6px' }}>
                  <button
                    onClick={() => {
                      if (onAddRedlineProposal) {
                        onAddRedlineProposal({
                          ...selectionTarget,
                          proposalType: 'deletion',
                          proposedText: '',
                        });
                      }
                      setSelectionTarget(null);
                    }}
                    style={{
                      flex: 1,
                      padding: '6px',
                      fontSize: '11px',
                      fontWeight: 600,
                      backgroundColor: '#fff1f2',
                      color: '#be123c',
                      border: '1px solid #fca5a5',
                      borderRadius: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    ✂️ Suggest Deletion
                  </button>
                  <button
                    onClick={() => setShowReplacementInput(true)}
                    style={{
                      flex: 1,
                      padding: '6px',
                      fontSize: '11px',
                      fontWeight: 600,
                      backgroundColor: '#eff6ff',
                      color: '#1d4ed8',
                      border: '1px solid #93c5fd',
                      borderRadius: '4px',
                      cursor: 'pointer',
                    }}
                  >
                    ✏️ Suggest Replacement
                  </button>
                </div>
              ) : (
                <div>
                  <div style={{ fontSize: '10px', fontWeight: 600, color: '#334155', marginBottom: '4px' }}>
                    Proposed Replacement:
                  </div>
                  <textarea
                    autoFocus
                    rows={2}
                    value={replacementInputText}
                    onChange={(e) => setReplacementInputText(e.target.value)}
                    style={{ width: '100%', padding: '6px', fontSize: '11px', borderRadius: '4px', border: '1px solid #cbd5e1', marginBottom: '6px' }}
                  />

                  {/* Text length diff warning notice */}
                  {Math.abs(replacementInputText.length - selectionTarget.originalText.length) > 10 && (
                    <div style={{ fontSize: '10px', color: '#b45309', backgroundColor: '#fef3c7', padding: '6px', borderRadius: '4px', marginBottom: '8px', lineHeight: 1.3 }}>
                      ⚠️ Note: PDF text is at fixed coordinates. Significantly longer replacement text may overflow adjacent content.
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                    <button
                      onClick={() => setShowReplacementInput(false)}
                      style={{ padding: '4px 8px', fontSize: '11px', cursor: 'pointer' }}
                    >
                      Back
                    </button>
                    <button
                      onClick={() => {
                        if (replacementInputText.trim() && onAddRedlineProposal) {
                          onAddRedlineProposal({
                            ...selectionTarget,
                            proposalType: 'replacement',
                            proposedText: replacementInputText.trim(),
                          });
                          setSelectionTarget(null);
                        }
                      }}
                      style={{ padding: '4px 8px', fontSize: '11px', backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', fontWeight: 600, cursor: 'pointer' }}
                    >
                      Submit Proposal
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Click to Add Comment Popover */}
          {newCommentTarget && newCommentTarget.pageNumber === pageNum && (
            <div
              style={{
                position: 'absolute',
                left: `${newCommentTarget.x * scale}px`,
                top: `${newCommentTarget.y * scale}px`,
                backgroundColor: '#ffffff',
                border: '1px solid #cbd5e1',
                borderRadius: '8px',
                padding: '12px',
                boxShadow: '0 10px 25px -5px rgba(0,0,0,0.2)',
                zIndex: 50,
                width: '240px',
                transform: 'translate(-50%, 10px)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{ fontSize: '11px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                Add Comment on Page {pageNum}
              </div>
              <textarea
                autoFocus
                rows={2}
                placeholder="Type your comment..."
                value={newCommentText}
                onChange={(e) => setNewCommentText(e.target.value)}
                style={{ width: '100%', padding: '6px', fontSize: '12px', borderRadius: '4px', border: '1px solid #cbd5e1', marginBottom: '8px' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px' }}>
                <button onClick={() => setNewCommentTarget(null)} style={{ padding: '4px 8px', fontSize: '11px', cursor: 'pointer' }}>Cancel</button>
                <button
                  onClick={() => {
                    if (newCommentText.trim() && onAddComment) {
                      onAddComment({
                        pageNumber: pageNum,
                        x: newCommentTarget.x,
                        y: newCommentTarget.y,
                        content: newCommentText.trim(),
                      });
                      setNewCommentTarget(null);
                      setNewCommentText('');
                    }
                  }}
                  style={{ padding: '4px 8px', fontSize: '11px', backgroundColor: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Post
                </button>
              </div>
            </div>
          )}
          {/* Highlights overlay */}
          {pageMatches.length > 0 && (
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 10 }}>
              {pageMatches.map((match, idx) => {
                const globalIdx = matches.indexOf(match);
                const isCurrent = globalIdx === currentMatch;
                return (
                  <div
                    key={idx}
                    style={{
                      position: 'absolute',
                      left: match.x * scale,
                      top: match.y * scale,
                      width: match.w * scale,
                      height: match.h * scale,
                      backgroundColor: isCurrent ? 'rgba(234, 179, 8, 0.45)' : 'rgba(254, 240, 138, 0.6)',
                      border: isCurrent ? '1.5px solid #d97706' : '0.5px dashed #f59e0b',
                      borderRadius: 2,
                      boxSizing: 'border-box',
                      pointerEvents: 'none',
                    }}
                  />
                );
              })}
            </div>
          )}
          {diffReady && (
            <DiffOverlay
              changes={getChangesForPage(pageNum - 1)}
              scale={scale}
              pageHeight={pageHeight}
            />
          )}
        </div>
      </div>
    );
  };

  if (status === 'error') {
    return (
      <div style={styles.center}>
        <div style={styles.errorIcon}>⚠️</div>
        <p style={styles.errorText}>Could not load this document.</p>
        <p style={styles.errorSub}>The signed link may have expired or is invalid.</p>
        <button
          style={styles.retryBtn}
          onClick={onRetry || (() => window.location.reload())}
        >
          🔄 Refresh & Retry
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} style={styles.container}>
      <PdfToolbar
        pageNumber={pageNumber}
        numPages={numPages}
        scale={scale}
        title={title}
        url={url}
        allowDownload={allowDownload}
        token={token}
        continuousScroll={continuousScroll}
        onToggleLayout={handleToggleLayout}
        onPrevPage={() => goToPage(pageNumber - 1, true)}
        onNextPage={() => goToPage(pageNumber + 1, true)}
        onGoToPage={goToPage}
        onZoomIn={() => setScale(s => Math.min(2.0, s + 0.1))}
        onZoomOut={() => setScale(s => Math.max(0.5, s - 0.1))}
        onFitWidth={fitToWidth}
        onFullscreen={toggleFullscreen}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        matchCount={matches.length}
        currentMatchIndex={currentMatch}
        onNextMatch={goToNextMatch}
        onPrevMatch={goToPrevMatch}
        isMobile={isMobile}
        diffReady={diffReady}
        showDiffPanel={showDiffPanel}
        onToggleDiffPanel={() => setShowDiffPanel(prev => !prev)}
        onToggleCommentPanel={onToggleCommentPanel}
        commentCount={commentCount}
        showCommentPanel={showCommentPanel}
        onToggleRedlinePanel={onToggleRedlinePanel}
        redlineCount={redlineCount}
        showRedlinePanel={showRedlinePanel}
      />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden', position: 'relative', width: '100%' }}>
        <div
          ref={pageAreaRef}
          style={styles.pageArea}
          onScroll={handleScroll}
        >
          {status === 'loading' && (
            <div style={styles.loaderContainer}>
              <div style={styles.spinner} />
              <p style={styles.loadingText}>Loading document...</p>
            </div>
          )}
          {status === 'empty' && (
            <div style={styles.loaderContainer}>
              <p style={styles.loadingText}>This document appears to be empty.</p>
            </div>
          )}

          <Document
            file={url}
            onLoadSuccess={onLoadSuccess}
            onLoadError={onLoadError}
            loading={null}
          >
            {status === 'success' && (
              continuousScroll ? (
                <div style={styles.scrollContainer}>
                  {Array.from({ length: numPages }, (_, i) => renderSinglePage(i + 1))}
                </div>
              ) : (
                renderSinglePage(pageNumber)
              )
            )}
          </Document>
        </div>

        {diffReady && (
          <DiffPanel
            changeMap={changeMap}
            diffStats={diffStats}
            summary={summary}
            summaryLoading={summaryLoading}
            visible={showDiffPanel}
            onChangeClick={(change) => {
              goToPage(change.page + 1, true);
            }}
            token={token}
            onPageClick={(page) => {
              goToPage(page, true);
            }}
          />
        )}
      </div>

      {/* CSS injection for Spinner keyframes */}
      <style dangerouslySetInnerHTML={{__html: `
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}} />
    </div>
  );
}

const styles = {
  container: {
    display: 'flex',
    flexDirection: 'column',
    height: '100%',
    background: '#f1f5f9',
    position: 'relative',
    overflow: 'hidden',
  },
  pageArea: {
    flex: 1,
    overflow: 'auto',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    padding: '24px 16px',
    position: 'relative',
    scrollBehavior: 'smooth',
  },
  scrollContainer: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 20,
    width: '100%',
  },
  pageCard: {
    background: '#fff',
    borderRadius: 8,
    boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -2px rgba(0, 0, 0, 0.1)',
    padding: 8,
    border: '0.5px solid #e2e8f0',
    transition: 'transform 0.2s ease',
  },
  pageLoading: {
    padding: '40px 100px',
    color: '#64748b',
    fontSize: 14,
    fontWeight: 500,
  },
  loaderContainer: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: '10%',
    gap: 12,
  },
  spinner: {
    width: 32,
    height: 32,
    border: '3px solid #e2e8f0',
    borderTop: '3px solid #0f172a',
    borderRadius: '50%',
    animation: 'spin 0.8s linear infinite',
  },
  loadingText: {
    color: '#475569',
    fontSize: 14,
    fontWeight: 500,
    margin: 0,
  },
  center: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    minHeight: 400,
    padding: '32px',
    textAlign: 'center',
    background: '#f8fafc',
    borderRadius: 12,
    border: '0.5px dashed #cbd5e1',
  },
  errorIcon: {
    fontSize: 40,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 16,
    fontWeight: 600,
    color: '#dc2626',
    margin: '0 0 6px 0',
  },
  errorSub: {
    fontSize: 13,
    color: '#64748b',
    margin: '0 0 16px 0',
  },
  retryBtn: {
    padding: '8px 16px',
    background: '#0f172a',
    color: '#fff',
    border: 'none',
    borderRadius: 8,
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
    transition: 'background 0.2s ease',
  },
};
