import { useEffect, useState, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import api from '../utils/api';
import PasswordGate from '../components/PasswordGate';
import PdfViewer from '../components/PdfViewer';
import useSocket from '../hooks/useSocket';
import useSignedUrlRefresh from '../hooks/useSignedUrlRefresh';
import ConnectionStatus from '../components/ConnectionStatus';
import ViewerToast from '../components/ViewerToast';
import ReviewBanner from '../components/ReviewBanner';
import CommentPanel from '../components/CommentPanel';
import RedlinePanel from '../components/RedlinePanel';
import { useAuth } from '../context/AuthContext';

export default function Viewer() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState('loading'); // loading | pdf | password | error
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);

  useEffect(() => {
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  
  // Versions and URL states
  const [pdfUrlA, setPdfUrlA] = useState(null);
  const [pdfUrlB, setPdfUrlB] = useState(null);
  const [versionA, setVersionA] = useState(null);
  const [versionB, setVersionB] = useState(null);
  const [versions, setVersions] = useState([]);
  const [compareMode, setCompareMode] = useState(false);
  const [unlockedPassword, setUnlockedPassword] = useState('');
  const [loadingA, setLoadingA] = useState(false);
  const [loadingB, setLoadingB] = useState(false);
  const [activeDiff, setActiveDiff] = useState(null);

  const { user: currentUser } = useAuth();

  // Phase 10 Collaboration & Approval States
  const [allowComments, setAllowComments] = useState(true);
  const [approvalStatus, setApprovalStatus] = useState('Draft');
  const [approvalHistory, setApprovalHistory] = useState([]);
  const [activeThreads, setActiveThreads] = useState([]);
  const [previousThreads, setPreviousThreads] = useState([]);
  const [allComments, setAllComments] = useState([]);
  const [activeCommentId, setActiveCommentId] = useState(null);
  const [showCommentPanel, setShowCommentPanel] = useState(false);
  const [showResolved, setShowResolved] = useState(false);
  const [mentionCandidates, setMentionCandidates] = useState([]);

  // Phase 10.6 Redline States
  const [redlines, setRedlines] = useState([]);
  const [activeProposalId, setActiveProposalId] = useState(null);
  const [showRedlinePanel, setShowRedlinePanel] = useState(false);
  const [applyingRedlines, setApplyingRedlines] = useState(false);

  const [title, setTitle] = useState('');
  const [allowDownload, setAllowDownload] = useState(false);
  const [showWatermark, setShowWatermark] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [docId, setDocId] = useState(null);
  const [docOwnerId, setDocOwnerId] = useState(null);
  const [versionNumber, setVersionNumber] = useState(null);
  const [toastMessage, setToastMessage] = useState('');
  const [unlockTicket, setUnlockTicket] = useState(null);

  // Proves to the document endpoints that this viewer opened a valid share link
  const shareHeaders = useMemo(() => ({
    'X-Share-Token': token,
    ...(unlockTicket && { 'X-Unlock-Ticket': unlockTicket }),
  }), [token, unlockTicket]);

  const fetchVersionUrl = async (versionNum) => {
    try {
      if (unlockedPassword) {
        const res = await api.post(`/share/${token}/unlock`, { 
          password: unlockedPassword, 
          versionNumber: versionNum 
        }, { skipAuthRedirect: true });
        return { signedUrl: res.data.signedUrl, diff: res.data.diff };
      } else {
        const res = await api.get(`/share/${token}?version=${versionNum}`, { 
          skipAuthRedirect: true 
        });
        return { signedUrl: res.data.signedUrl, diff: res.data.diff };
      }
    } catch (err) {
      console.error('Failed to fetch version URL:', err);
      alert('Failed to load version: ' + (err.response?.data?.error || err.message));
      return null;
    }
  };

  const handleRetryA = async () => {
    const result = await fetchVersionUrl(versionA);
    if (result) {
      setPdfUrlA(result.signedUrl);
      setActiveDiff(result.diff || null);
    }
  };

  const handleRetryB = async () => {
    const result = await fetchVersionUrl(versionB);
    if (result) setPdfUrlB(result.signedUrl);
  };

  useEffect(() => {
    async function resolve() {
      try {
        const res = await api.get(`/share/${token}`, { skipAuthRedirect: true });
        setPdfUrlA(res.data.signedUrl);
        setTitle(res.data.title);
        setAllowDownload(res.data.allowDownload);
        setShowWatermark(res.data.showWatermark || false);
        setVersions(res.data.versions || []);
        setAllowComments(res.data.allowComments ?? true);
        setApprovalStatus(res.data.approvalStatus || 'Draft');
        setDocId(res.data.documentId);
        setDocOwnerId(res.data.ownerId || null);
        setVersionNumber(res.data.versionNumber);
        if (res.data.versions && res.data.versions.length > 0) {
          setVersionA(res.data.versions[0].versionNumber);
        }
        setActiveDiff(res.data.diff || null);
        setState('pdf');
      } catch (err) {
        const data = err.response?.data;
        if (data?.isUnderReview) {
          setState('error');
          setErrorMsg('This document is currently under review and is not publicly accessible.');
        } else if (data?.requiresPassword) {
          setTitle(data.title);
          setAllowDownload(data.allowDownload);
          setShowWatermark(data.showWatermark || false);
          setState('password');
        } else if (data?.requiresLogin) {
          setState('error');
          setErrorMsg('This link is private. Please log in to access it.');
        } else if (err.response?.status === 410) {
          setState('error');
          setErrorMsg('This link has expired.');
        } else if (err.response?.status === 403) {
          setState('error');
          setErrorMsg('You do not have access to this document.');
        } else {
          setState('error');
          setErrorMsg('Link not found or invalid.');
        }
      }
    }
    resolve();
  }, [token]);

  const handleVersionChange = async (pane, versionNum) => {
    const num = parseInt(versionNum, 10);
    if (pane === 'A') {
      setLoadingA(true);
      setVersionA(num);
      const result = await fetchVersionUrl(num);
      if (result) {
        setPdfUrlA(result.signedUrl);
        setActiveDiff(result.diff || null);
      } else {
        setActiveDiff(null);
      }
      setLoadingA(false);
    } else {
      setLoadingB(true);
      setVersionB(num);
      const result = await fetchVersionUrl(num);
      if (result) setPdfUrlB(result.signedUrl);
      setLoadingB(false);
    }
  };

  const toggleCompareMode = async () => {
    const nextMode = !compareMode;
    setCompareMode(nextMode);
    if (nextMode) {
      if (versions.length > 1 && !pdfUrlB) {
        const defaultB = versions[1].versionNumber;
        setVersionB(defaultB);
        setLoadingB(true);
        const result = await fetchVersionUrl(defaultB);
        if (result?.signedUrl) setPdfUrlB(result.signedUrl);
        setLoadingB(false);
      } else if (versions.length === 1 && !pdfUrlB) {
        setVersionB(versions[0].versionNumber);
        setPdfUrlB(pdfUrlA);
      }
    }
  };

  const handleDocUpdated = useCallback((payload) => {
    if (!payload || !payload.signedUrl) return;
    setPdfUrlA(payload.signedUrl);
    setVersionNumber(payload.versionNumber);
    setToastMessage(`Document updated to version ${payload.versionNumber}`);
    setVersions(prev => {
      if (prev.some(v => v.versionNumber === payload.versionNumber)) return prev;
      const newVer = {
        versionNumber: payload.versionNumber,
        fileSize: payload.fileSize || null,
        uploadedAt: payload.updatedAt || new Date().toISOString()
      };
      return [newVer, ...prev];
    });
    setVersionA(payload.versionNumber);
  }, []);

  const { connected, reconnecting, viewerCount, socket } = useSocket({
    docId,
    shareToken: token,
    unlockTicket,
    password: unlockedPassword,
    currentVersion: versionNumber,
    onDocUpdated: handleDocUpdated,
  });

  const fetchComments = useCallback(async (dId) => {
    if (!dId) return;
    try {
      const res = await api.get(`/documents/${dId}/comments`, { skipAuthRedirect: true, headers: shareHeaders });
      setActiveThreads(res.data.activeThreads || []);
      setPreviousThreads(res.data.previousThreads || []);
      
      const activeList = (res.data.activeThreads || []).flatMap(t => [t, ...(t.replies || [])]);
      const prevList = (res.data.previousThreads || []).flatMap(t => [t, ...(t.replies || [])]);
      setAllComments([...activeList, ...prevList]);
    } catch (err) {
      console.error('Failed to load comments:', err);
    }
  }, [shareHeaders]);

  const fetchApprovalHistory = useCallback(async (dId) => {
    if (!dId) return;
    try {
      const res = await api.get(`/documents/${dId}/approval/history`, { skipAuthRedirect: true, headers: shareHeaders });
      setApprovalStatus(res.data.approvalStatus || 'Draft');
      setApprovalHistory(res.data.rounds || []);
    } catch (err) {
      console.error('Failed to load approval history:', err);
    }
  }, [shareHeaders]);

  const fetchMentionCandidates = useCallback(async (dId) => {
    if (!dId) return;
    try {
      const res = await api.get(`/documents/${dId}/comments/users-for-mention`, { skipAuthRedirect: true, headers: shareHeaders });
      setMentionCandidates(res.data || []);
    } catch (err) {
      console.error('Failed to load mention candidates:', err);
    }
  }, [shareHeaders]);

  const fetchRedlines = useCallback(async (dId) => {
    if (!dId) return;
    try {
      const res = await api.get(`/documents/${dId}/redlines`, { skipAuthRedirect: true, headers: shareHeaders });
      setRedlines(res.data.proposals || []);
    } catch (err) {
      console.error('Failed to load redline proposals:', err);
    }
  }, [shareHeaders]);

  useEffect(() => {
    if (docId) {
      fetchComments(docId);
      fetchApprovalHistory(docId);
      fetchMentionCandidates(docId);
      fetchRedlines(docId);
    }
  }, [docId, fetchComments, fetchApprovalHistory, fetchMentionCandidates, fetchRedlines]);

  // Socket event listeners for real-time collaboration updates
  useEffect(() => {
    if (!socket || !docId) return;

    const handleCommentAdded = () => fetchComments(docId);
    const handleCommentUpdated = () => fetchComments(docId);
    const handleCommentDeleted = () => fetchComments(docId);
    const handleCommentResolved = () => fetchComments(docId);
    const handleApprovalUpdated = (payload) => {
      if (payload?.approvalStatus) setApprovalStatus(payload.approvalStatus);
      fetchApprovalHistory(docId);
    };

    const handleRedlineCreated = () => fetchRedlines(docId);
    const handleRedlineUpdated = () => fetchRedlines(docId);
    const handleRedlineApplied = () => {
      fetchRedlines(docId);
      fetchApprovalHistory(docId);
    };

    socket.on('comment:added', handleCommentAdded);
    socket.on('comment:updated', handleCommentUpdated);
    socket.on('comment:deleted', handleCommentDeleted);
    socket.on('comment:resolved', handleCommentResolved);
    socket.on('approval:updated', handleApprovalUpdated);
    socket.on('redline:created', handleRedlineCreated);
    socket.on('redline:updated', handleRedlineUpdated);
    socket.on('redline:applied', handleRedlineApplied);

    return () => {
      socket.off('comment:added', handleCommentAdded);
      socket.off('comment:updated', handleCommentUpdated);
      socket.off('comment:deleted', handleCommentDeleted);
      socket.off('comment:resolved', handleCommentResolved);
      socket.off('approval:updated', handleApprovalUpdated);
      socket.off('redline:created', handleRedlineCreated);
      socket.off('redline:updated', handleRedlineUpdated);
      socket.off('redline:applied', handleRedlineApplied);
    };
  }, [socket, docId, fetchComments, fetchApprovalHistory, fetchRedlines]);

  const handleAddRedlineProposal = async (proposalData) => {
    if (!docId) return;
    try {
      await api.post(`/documents/${docId}/redlines`, {
        ...proposalData,
        versionId: versions.find(v => v.versionNumber === versionNumber)?.id,
      }, { skipAuthRedirect: true, headers: shareHeaders });
      fetchRedlines(docId);
      setToastMessage('Redline proposal submitted');
    } catch (err) {
      alert('Failed to submit proposal: ' + (err.response?.data?.error || err.message));
    }
  };

  const handleRedlineDecision = async (proposalId, decision) => {
    if (!docId) return;
    try {
      await api.patch(`/documents/${docId}/redlines/${proposalId}/decision`, { decision });
      fetchRedlines(docId);
      setToastMessage(`Proposal ${decision}`);
    } catch (err) {
      alert(`Failed to ${decision} proposal: ` + (err.response?.data?.error || err.message));
    }
  };

  const handleApplyRedlines = async () => {
    if (!docId) return;
    setApplyingRedlines(true);
    try {
      const res = await api.post(`/documents/${docId}/redlines/apply`);
      setToastMessage(`Applied accepted redlines into version ${res.data.newVersionNumber}`);
      fetchRedlines(docId);
      setShowRedlinePanel(false);
    } catch (err) {
      alert('Failed to apply redlines: ' + (err.response?.data?.error || err.message));
    } finally {
      setApplyingRedlines(false);
    }
  };

  const handleAddComment = async (commentData) => {
    if (!docId) return;
    try {
      const res = await api.post(`/documents/${docId}/comments`, commentData, { skipAuthRedirect: true, headers: shareHeaders });
      fetchComments(docId);
      setActiveCommentId(res.data.id);
      setShowCommentPanel(true);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to post comment');
    }
  };

  const handleEditComment = async (commentId, content) => {
    try {
      await api.patch(`/comments/${commentId}`, { content });
      fetchComments(docId);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to edit comment');
    }
  };

  const handleDeleteComment = async (commentId) => {
    try {
      await api.delete(`/comments/${commentId}`);
      fetchComments(docId);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to delete comment');
    }
  };

  const handleResolveComment = async (commentId) => {
    try {
      await api.post(`/comments/${commentId}/resolve`);
      fetchComments(docId);
    } catch (err) {
      alert(err.response?.data?.error || 'Failed to resolve comment');
    }
  };

  // Fetched rather than opened in a tab, which could not send the access headers
  const handleExportReport = async () => {
    if (!docId) return;
    try {
      const res = await api.get(`/documents/${docId}/comments/export`, {
        skipAuthRedirect: true, headers: shareHeaders, responseType: 'blob',
      });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `livepdf-comments-${docId}.${res.data.type.includes('json') ? 'json' : 'pdf'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      alert('Failed to export comments');
    }
  };

  useSignedUrlRefresh({
    token,
    active: state === 'pdf',
    onRefresh: (newUrl) => setPdfUrlA(newUrl),
  });

  if (state === 'loading') return <div style={styles.center}>Loading document…</div>;

  if (state === 'error') return (
    <div style={styles.center}>
      <h2 style={{ color: '#b91c1c' }}>Cannot open document</h2>
      <p style={{ color: '#555', marginTop: 8 }}>{errorMsg}</p>
      {errorMsg.includes('Please log in') && (
        <button
          onClick={() => navigate(`/login?redirectTo=/view/${token}`)}
          style={styles.loginBtn}
        >
          Log In
        </button>
      )}
    </div>
  );

  if (state === 'password') return (
    <PasswordGate
      token={token}
      onUnlock={(url, dl, pass, versionsData, documentId, verNum, diff, sw, ticket, ownerId, commentsAllowed) => { 
        setPdfUrlA(url); 
        setAllowDownload(dl); 
        setShowWatermark(sw || false);
        setUnlockedPassword(pass);
        setVersions(versionsData || []);
        if (versionsData && versionsData.length > 0) {
          setVersionA(versionsData[0].versionNumber);
        }
        setDocId(documentId);
        setVersionNumber(verNum);
        setUnlockTicket(ticket || null);
        setDocOwnerId(ownerId || null);
        setAllowComments(commentsAllowed ?? true);
        setActiveDiff(diff || null);
        setState('pdf'); 
      }}
    />
  );

  return (
    <div style={styles.page}>
      {/* Review Banner for Pending Review documents */}
      <ReviewBanner
        docId={docId}
        approvalStatus={approvalStatus}
        approvalHistory={approvalHistory}
        currentUser={currentUser}
        onDecisionSubmitted={() => {
          fetchApprovalHistory(docId);
        }}
      />

      <div style={{
        ...styles.header,
        height: isMobile ? 'auto' : 52,
        flexDirection: isMobile ? 'column' : 'row',
        alignItems: isMobile ? 'stretch' : 'center',
        paddingBottom: isMobile ? 8 : 0,
        paddingTop: isMobile ? 8 : 0,
        gap: isMobile ? 8 : 12,
      }}>
        <div style={{
          ...styles.headerLeft,
          justifyContent: isMobile ? 'space-between' : 'flex-start',
        }}>
          <span style={styles.title}>{title}</span>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <ConnectionStatus connected={connected} reconnecting={reconnecting} />
            {viewerCount > 1 && (
              <span style={styles.viewerCount}>({viewerCount} viewing)</span>
            )}
          </div>
        </div>
        
        <div style={{
          ...styles.headerRight,
          justifyContent: isMobile ? 'space-between' : 'flex-end',
          width: isMobile ? '100%' : 'auto',
        }}>
          {versions.length > 1 && (
            <button 
              onClick={toggleCompareMode} 
              style={{
                ...styles.compareToggleBtn,
                ...(compareMode ? styles.compareToggleBtnActive : {})
              }}
            >
              ⚖️ Compare Versions
            </button>
          )}

          {!compareMode && versions.length > 0 && (
            <div style={styles.versionSelector}>
              <span style={styles.versionLabel}>Version: </span>
              <select
                style={styles.select}
                value={versionA || ''}
                onChange={(e) => handleVersionChange('A', e.target.value)}
                disabled={loadingA}
              >
                {versions.map(v => (
                  <option key={v.versionNumber} value={v.versionNumber}>
                    v{v.versionNumber} ({new Date(v.uploadedAt).toLocaleDateString()})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {compareMode ? (
        <div style={{
          ...styles.compareContainer,
          flexDirection: isMobile ? 'column' : 'row',
          overflow: isMobile ? 'auto' : 'hidden',
        }}>
          <div style={{
            ...styles.comparePane,
            flex: isMobile ? 'none' : 1,
            height: isMobile ? '500px' : 'auto',
          }}>
            <div style={styles.paneHeader}>
              <div style={styles.paneInfo}>
                <span style={styles.paneLabel}>Version A:</span>
                <select
                  style={styles.paneSelect}
                  value={versionA || ''}
                  onChange={(e) => handleVersionChange('A', e.target.value)}
                  disabled={loadingA}
                >
                  {versions.map(v => (
                    <option key={v.versionNumber} value={v.versionNumber}>v{v.versionNumber}</option>
                  ))}
                </select>
              </div>
            </div>
            {loadingA ? (
              <div style={styles.paneLoading}>Loading Version A...</div>
            ) : (
              <PdfViewer
                url={pdfUrlA}
                title={`Version A (v${versionA})`}
                allowDownload={allowDownload}
                showWatermark={showWatermark}
                onRetry={handleRetryA}
                socket={socket}
                initialDiff={activeDiff}
                token={token}
                isMobile={isMobile}
                comments={allComments}
                activeCommentId={activeCommentId}
                onSelectComment={(c) => {
                  setActiveCommentId(c.id);
                  setShowCommentPanel(true);
                }}
                onAddComment={handleAddComment}
                showResolved={showResolved}
                allowComments={allowComments}
                currentUserId={currentUser?.id}
                onToggleCommentPanel={() => setShowCommentPanel(!showCommentPanel)}
                commentCount={allComments.length}
                showCommentPanel={showCommentPanel}
                redlines={redlines}
                activeProposalId={activeProposalId}
                onSelectProposal={(p) => {
                  setActiveProposalId(p.id);
                  setShowRedlinePanel(true);
                }}
                onAddRedlineProposal={handleAddRedlineProposal}
                onToggleRedlinePanel={() => setShowRedlinePanel(!showRedlinePanel)}
                redlineCount={redlines.filter(r => r.status === 'pending' || r.status === 'accepted').length}
                showRedlinePanel={showRedlinePanel}
              />
            )}
          </div>

          <div style={{
            ...styles.comparePane,
            flex: isMobile ? 'none' : 1,
            height: isMobile ? '500px' : 'auto',
          }}>
            <div style={styles.paneHeader}>
              <div style={styles.paneInfo}>
                <span style={styles.paneLabel}>Version B:</span>
                <select
                  style={styles.paneSelect}
                  value={versionB || ''}
                  onChange={(e) => handleVersionChange('B', e.target.value)}
                  disabled={loadingB}
                >
                  {versions.map(v => (
                    <option key={v.versionNumber} value={v.versionNumber}>v{v.versionNumber}</option>
                  ))}
                </select>
              </div>
            </div>
            {loadingB ? (
              <div style={styles.paneLoading}>Loading Version B...</div>
            ) : (
              <PdfViewer
                url={pdfUrlB}
                title={`Version B (v${versionB})`}
                allowDownload={allowDownload}
                onRetry={handleRetryB}
                token={token}
                isMobile={isMobile}
                comments={allComments}
                activeCommentId={activeCommentId}
                onSelectComment={(c) => {
                  setActiveCommentId(c.id);
                  setShowCommentPanel(true);
                }}
                onAddComment={handleAddComment}
                showResolved={showResolved}
                allowComments={allowComments}
                currentUserId={currentUser?.id}
                onToggleCommentPanel={() => setShowCommentPanel(!showCommentPanel)}
                commentCount={allComments.length}
                showCommentPanel={showCommentPanel}
                redlines={redlines}
                activeProposalId={activeProposalId}
                onSelectProposal={(p) => {
                  setActiveProposalId(p.id);
                  setShowRedlinePanel(true);
                }}
                onAddRedlineProposal={handleAddRedlineProposal}
                onToggleRedlinePanel={() => setShowRedlinePanel(!showRedlinePanel)}
                redlineCount={redlines.filter(r => r.status === 'pending' || r.status === 'accepted').length}
                showRedlinePanel={showRedlinePanel}
              />
            )}
          </div>
        </div>
      ) : (
        <PdfViewer
          url={pdfUrlA}
          title={title}
          allowDownload={allowDownload}
          showWatermark={showWatermark}
          onRetry={handleRetryA}
          socket={socket}
          initialDiff={activeDiff}
          token={token}
          isMobile={isMobile}
          comments={allComments}
          activeCommentId={activeCommentId}
          onSelectComment={(c) => {
            setActiveCommentId(c.id);
            setShowCommentPanel(true);
          }}
          onAddComment={handleAddComment}
          showResolved={showResolved}
          allowComments={allowComments}
          currentUserId={currentUser?.id}
          onToggleCommentPanel={() => setShowCommentPanel(!showCommentPanel)}
          commentCount={allComments.length}
          showCommentPanel={showCommentPanel}
          redlines={redlines}
          activeProposalId={activeProposalId}
          onSelectProposal={(p) => {
            setActiveProposalId(p.id);
            setShowRedlinePanel(true);
          }}
          onAddRedlineProposal={handleAddRedlineProposal}
          onToggleRedlinePanel={() => setShowRedlinePanel(!showRedlinePanel)}
          redlineCount={redlines.filter(r => r.status === 'pending' || r.status === 'accepted').length}
          showRedlinePanel={showRedlinePanel}
        />
      )}

      {/* Slide-over Comment Panel */}
      <CommentPanel
        isOpen={showCommentPanel}
        onClose={() => setShowCommentPanel(false)}
        docId={docId}
        currentVersionNumber={versionNumber}
        activeThreads={activeThreads}
        previousThreads={previousThreads}
        activeCommentId={activeCommentId}
        onSelectComment={(c) => setActiveCommentId(c.id)}
        allowComments={allowComments}
        onAddComment={handleAddComment}
        onEditComment={handleEditComment}
        onDeleteComment={handleDeleteComment}
        onResolveComment={handleResolveComment}
        onExportReport={handleExportReport}
        showResolved={showResolved}
        onToggleShowResolved={setShowResolved}
        currentUser={currentUser}
        mentionCandidates={mentionCandidates}
      />

      {/* Slide-over Redline Panel */}
      {showRedlinePanel && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            right: 0,
            bottom: 0,
            width: '380px',
            maxWidth: '100vw',
            zIndex: 100,
            boxShadow: '-4px 0 25px rgba(0,0,0,0.15)',
          }}
        >
          <div style={{ position: 'relative', height: '100%' }}>
            <button
              onClick={() => setShowRedlinePanel(false)}
              style={{
                position: 'absolute',
                top: '14px',
                right: '14px',
                zIndex: 110,
                border: 'none',
                background: '#e2e8f0',
                borderRadius: '50%',
                width: '24px',
                height: '24px',
                cursor: 'pointer',
                fontSize: '12px',
                fontWeight: 700,
              }}
            >
              ✕
            </button>
            <RedlinePanel
              proposals={redlines}
              approvalStatus={approvalStatus}
              isOwner={currentUser && docOwnerId && currentUser.id === docOwnerId}
              onDecision={handleRedlineDecision}
              onApplyChanges={handleApplyRedlines}
              onSelectProposal={(p) => setActiveProposalId(p.id)}
              applying={applyingRedlines}
            />
          </div>
        </div>
      )}

      <ViewerToast
        message={toastMessage}
        onDismiss={() => setToastMessage('')}
      />
    </div>
  );
}

const styles = {
  page: { display: 'flex', flexDirection: 'column', height: '100vh', background: '#f0f0f0' },
  header: { background: '#fff', borderBottom: '0.5px solid #e0e0e0', padding: '0 1.5rem', height: 52, display: 'flex', alignItems: 'center', justifyContent: 'space-between', zIndex: 10 },
  headerLeft: { display: 'flex', alignItems: 'center', gap: 12 },
  viewerCount: { fontSize: 12, background: '#f1f5f9', padding: '2px 8px', borderRadius: 12, color: '#475569', fontWeight: 500, marginLeft: 8 },
  title: { fontSize: 15, fontWeight: 500, color: '#1a1a1a' },
  downloadBtn: { fontSize: 13, padding: '6px 14px', background: '#1a1a1a', color: '#fff', borderRadius: 6, textDecoration: 'none', fontWeight: 500 },
  iframe: { flex: 1, border: 'none', width: '100%', height: '100%' },
  center: { minHeight: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' },
  loginBtn: { marginTop: 12, padding: '8px 16px', background: '#1a1a1a', color: '#fff', border: 'none', borderRadius: 6, fontSize: 13, fontWeight: 500, cursor: 'pointer' },
  
  // Custom Styles for comparison & version selection
  headerRight: { display: 'flex', alignItems: 'center', gap: 12 },
  versionSelector: { display: 'flex', alignItems: 'center', gap: 6 },
  versionLabel: { fontSize: 13, color: '#555', fontWeight: 500 },
  select: { padding: '5px 10px', borderRadius: 6, border: '0.5px solid #d0d0d0', fontSize: 13, color: '#333', outline: 'none', background: '#fff', cursor: 'pointer' },
  compareToggleBtn: { fontSize: 13, padding: '6px 12px', background: '#f0f0ed', color: '#1a1a1a', border: '0.5px solid #d0d0d0', borderRadius: 6, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4, fontWeight: 500 },
  compareToggleBtnActive: { background: '#1a1a1a', color: '#fff', borderColor: '#1a1a1a' },
  
  compareContainer: { display: 'flex', flex: 1, overflow: 'hidden', background: '#e0e0e0', gap: 12, padding: 12 },
  comparePane: { display: 'flex', flexDirection: 'column', flex: 1, background: '#fff', borderRadius: 8, overflow: 'hidden', border: '0.5px solid #d0d0d0' },
  paneHeader: { background: '#fafafa', borderBottom: '0.5px solid #e0e0e0', padding: '8px 12px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13, fontWeight: 500, color: '#333' },
  paneInfo: { display: 'flex', alignItems: 'center', gap: 6 },
  paneLabel: { fontSize: 12, fontWeight: 600, color: '#555' },
  paneSelect: { padding: '3px 6px', borderRadius: 4, border: '0.5px solid #d0d0d0', outline: 'none', fontSize: 12, background: '#fff', cursor: 'pointer' },
  paneDownloadBtn: { fontSize: 11, padding: '4px 10px', background: '#f0f0ed', color: '#1a1a1a', borderRadius: 4, textDecoration: 'none', border: '0.5px solid #d0d0d0', fontWeight: 500 },
  paneLoading: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 14, color: '#666', background: '#fcfcfc' }
};
