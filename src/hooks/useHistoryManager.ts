import { useState, useRef, useEffect } from 'react';
import type { ChatMessage } from '../types';
import type { Profile } from '../lib/profile';
import type { MachineProfile } from '../components/MachineSelector';
import { listHistPage, getHist, renameHist, deleteHist, type HistoryItem } from '../lib/historyApi';

const PAGE_SIZE = 30;

export function useHistoryManager({
  profile,
  conversationId,
  setConversationId,
  setMessages,
  messagesRef,
  onRestoreMachine,
  stopGeneration,
  resetChat,
}: {
  profile: Profile;
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
  setMessages: React.Dispatch<React.SetStateAction<ChatMessage[]>>;
  messagesRef: React.MutableRefObject<ChatMessage[]>;
  onRestoreMachine?: (machine: MachineProfile) => void;
  stopGeneration: () => void;
  resetChat: () => void;
}) {
  const [showHistory, setShowHistory] = useState(false);
  const [histItems, setHistItems] = useState<HistoryItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histLoadingMore, setHistLoadingMore] = useState(false);
  const [histHasMore, setHistHasMore] = useState(false);
  const [histQuery, setHistQuery] = useState('');

  const reqSeqRef = useRef(0);
  const openSeqRef = useRef(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const queryRef = useRef(histQuery);
  queryRef.current = histQuery;

  // Invalidate any in-flight conversation loads whenever auth token changes (logout / account switch)
  useEffect(() => {
    openSeqRef.current += 1;
    if (profile.token) {
      void refreshHistList('');
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile.token]);

  const refreshHistList = async (qOverride?: string, force = false) => {
    const cur = profileRef.current;
    if (!force && !cur.email && !cur.token) return;
    const seq = ++reqSeqRef.current;
    const q = qOverride !== undefined ? qOverride : queryRef.current;
    setHistLoading(true);
    try {
      const page = await listHistPage({ q, limit: PAGE_SIZE, offset: 0 });
      if (seq !== reqSeqRef.current) return;
      setHistItems(page.conversations);
      setHistHasMore(page.hasMore);
    } catch {
      // offline or 401 handled globally by apiClient
    } finally {
      if (seq === reqSeqRef.current) setHistLoading(false);
    }
  };

  const loadMoreHist = async () => {
    if (histLoading || histLoadingMore || !histHasMore) return;
    const cur = profileRef.current;
    if (!cur.email && !cur.token) return;
    const seq = reqSeqRef.current;
    const q = queryRef.current;
    setHistLoadingMore(true);
    try {
      const page = await listHistPage({ q, limit: PAGE_SIZE, offset: histItems.length });
      if (seq !== reqSeqRef.current) return;
      setHistItems((prev) => {
        const seen = new Set(prev.map((x) => x.id));
        const next = [...prev];
        for (const item of page.conversations) {
          if (!seen.has(item.id)) next.push(item);
        }
        return next;
      });
      setHistHasMore(page.hasMore);
    } catch {
      /* ignore transient errors */
    } finally {
      setHistLoadingMore(false);
    }
  };

  // Debounced server-side FTS5 full-text search whenever query changes while panel is open
  useEffect(() => {
    if (!showHistory) return;
    const timer = window.setTimeout(() => {
      void refreshHistList(histQuery);
    }, histQuery.trim() ? 220 : 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [histQuery, showHistory]);

  const openHistoryPanel = () => {
    setShowHistory(true);
  };

  const openConversation = async (id: string) => {
    const openSeq = ++openSeqRef.current;
    const c = await getHist(id);
    if (openSeq !== openSeqRef.current || !c || !profileRef.current.token) return;
    const msgs: ChatMessage[] = [{ role: 'model', parts: [{ text: '' }] }];
    for (const m of c.messages || []) {
      if (m.role === 'user') {
        msgs.push({ role: 'user', parts: [{ text: m.content }] });
      } else {
        let parsedAnalysis: ChatMessage['analysis'] | undefined;
        if (m.analysis) {
          try {
            const a = JSON.parse(m.analysis);
            if (a && typeof a === 'object') parsedAnalysis = a;
          } catch { /* ignore invalid analysis JSON */ }
        }
        msgs.push({
          role: 'model',
          parts: [{ text: m.content }],
          ...(parsedAnalysis ? { analysis: parsedAnalysis } : {}),
        });
      }
    }
    // Restore saved CNC machine profile if present on the conversation
    const rawMachine = (c as { machine_profile?: string }).machine_profile;
    if (rawMachine && onRestoreMachine) {
      try {
        const mp = JSON.parse(rawMachine);
        if (mp && typeof mp.id === 'string' && typeof mp.name === 'string') {
          onRestoreMachine(mp);
        }
      } catch { /* ignore */ }
    }
    stopGeneration();
    setConversationId(id);
    const next = msgs.length > 1 ? msgs : [{ role: 'model' as const, parts: [{ text: '' }] }];
    messagesRef.current = next;
    setMessages(next);
    setShowHistory(false);
  };

  const handleRenameHist = (id: string, title: string) => {
    void renameHist(id, title).then(ok => {
      if (ok) void refreshHistList();
    });
  };

  const handleDeleteHist = (id: string) => {
    void deleteHist(id).then(ok => {
      if (ok) {
        if (conversationId === id) resetChat();
        void refreshHistList();
      }
    });
  };

  return {
    showHistory,
    setShowHistory,
    histItems,
    setHistItems,
    histLoading,
    histLoadingMore,
    histHasMore,
    histQuery,
    setHistQuery,
    refreshHistList,
    loadMoreHist,
    openHistoryPanel,
    openConversation,
    handleRenameHist,
    handleDeleteHist,
  };
}

export default useHistoryManager;
