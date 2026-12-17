import { Fragment } from 'react';
import { useAssistantName } from '../../shared/assistant';
import type { ReactNode, RefObject } from 'react';
import { CircleAlert, FolderOpen } from 'lucide-react';
import type { ApprovalOutcome, StageAssets } from '../../shared/protocol';
import { LetterDate } from './EaselLetters';
import { MessageMarkdown } from './markdown';
import { ApprovalReceipt, ApprovalStrip, WorkLetter } from './panels';
import { CharacterAvatar } from './stage';
import type { Conversation } from './state';
import { FirstRun } from './FirstRun';
import type { SettingsPageId } from './Settings';

interface Props {
  chat: RefObject<HTMLDivElement | null>;
  followChat: RefObject<boolean>;
  conversation?: Conversation;
  characterName: string;
  assets?: StageAssets;
  speaking?: string;
  renderAvatar?: (message: Conversation['messages'][number]) => ReactNode;
  connected: boolean;
  busy: ReadonlySet<string>;
  recentRows: ReactNode[];
  firstRun?: (page: SettingsPageId) => void;
  chooseProject: () => void;
  openRun: (id: string) => void;
  retryVerdict?: (id: string) => void;
  resolveApproval: (id: string, outcome: ApprovalOutcome) => void;
  directReceipt?: { turnId: string; text: string };
}

export function LetterTranscript({
  chat, followChat, conversation, characterName, assets, speaking, renderAvatar, connected,
  busy, recentRows, firstRun, chooseProject, openRun, retryVerdict, resolveApproval, directReceipt,
}: Props) {
  const messages = conversation?.messages ?? [];
  const assistant = useAssistantName();
  const runs = Object.values(conversation?.runs ?? {});
  const records = Object.values(conversation?.approvalRecords ?? {});
  const latestCharacter = messages.filter(message => message.role === 'character').at(-1)?.message_id;
  const stream = conversation?.characterStream;
  const streamingMessage = connected && stream?.streamId === conversation?.event_stream_id ? stream?.messageId : undefined;
  const runActive = runs.some(run => run.phase === 'running');

  function workLetters(messageId?: string) {
    if (!conversation) return null;
    const matching = runs.filter(run => run.sourceMessageId === messageId
      || (!messageId && !messages.some(message => message.message_id === run.sourceMessageId)));
    if (!matching.length) return null;
    return (
      <section className="work-letters" aria-label="会话工作笺">
        {matching.map(run => (
          <Fragment key={run.id}>
            <WorkLetter
              run={run}
              conversation={conversation}
              open={() => openRun(run.id)}
              retryDisabled={!connected || runActive || !!streamingMessage || busy.has(run.id)}
              retryVerdict={retryVerdict && (() => retryVerdict(run.id))}
            />
            {directReceipt?.turnId === run.id ? (
              <p className="steer-receipt" role="status">已补充给{assistant} · {directReceipt.text}</p>
            ) : null}
            {records.filter(record => record.turn_id === run.id).map(record => {
              const id = record.approval_id;
              if (record.resolution) return <ApprovalReceipt key={id} record={record} />;
              return conversation.approvals[id] ? (
                <div key={id} id={'letter-approval-' + id}>
                  <ApprovalStrip approval={record} busy={!connected || busy.has(id)} choose={outcome => resolveApproval(id, outcome)} />
                </div>
              ) : null;
            })}
          </Fragment>
        ))}
      </section>
    );
  }

  function failureLetters(messageId?: string) {
    return conversation?.letterFailures.filter(failure => failure.sourceId === messageId).map(failure => (
      <details className="letter-failure" key={failure.cursor}>
        <summary><CircleAlert size={14} />{failure.code ?? '对话异常'}<small>查看诊断</small></summary>
        <pre tabIndex={0}>{failure.message}</pre>
      </details>
    ));
  }

  const empty = !messages.length;
  const today = empty ? new Date().toISOString() : undefined;
  return (
    <div className="chat-scroll" data-empty-letter={empty || undefined} ref={chat} onScroll={event => {
      const view = event.currentTarget;
      followChat.current = view.scrollHeight - view.scrollTop - view.clientHeight < 96;
    }}>
      {conversation ? (
        <div className="transcript" aria-label="会话记录">
          {empty && <LetterDate at={today} dateOnly />}
          {messages.map((message, index) => {
            const streaming = !message.timestamp && message.message_id === streamingMessage;
            const isCharacter = message.role === 'character';
            return (
              <Fragment key={message.message_id}>
                <LetterDate at={message.timestamp} previous={messages[index - 1]?.timestamp} />
                <article className={`message ${message.role}`} aria-label={isCharacter ? characterName : '你'} data-streaming={streaming || undefined}>
                  {isCharacter ? (renderAvatar ? renderAvatar(message) :
                    <CharacterAvatar
                      assets={assets}
                      embodiment={message.embodiment}
                      messageId={message.message_id}
                      streaming={streaming}
                      latest={message.message_id === latestCharacter}
                      speaking={speaking === message.message_id}
                    />
                  ) : null}
                  <MessageMarkdown text={message.text} />
                </article>
                {workLetters(message.message_id)}
                {failureLetters(message.message_id)}
              </Fragment>
            );
          })}
          {workLetters()}
          {failureLetters()}
        </div>
      ) : (
        <section className="letter-start">
          <LetterDate at={today} dateOnly />
          {recentRows.length ? (
            <>
              <h2>最近会话</h2>
              <div className="recent-list">{recentRows}</div>
            </>
          ) : null}
          {firstRun ? <FirstRun disabled={busy.has('project')} chooseProject={chooseProject} settings={firstRun} /> : (
            <button className="button quiet" disabled={!connected || busy.has('project')} onClick={chooseProject}>
              <FolderOpen size={16} />打开项目
            </button>
          )}
        </section>
      )}
    </div>
  );
}
