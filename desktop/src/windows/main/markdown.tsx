import { memo } from 'react';
import Markdown from 'react-markdown';
import type { Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const plugins = [remarkGfm];
const components: Components = {
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
    : <span>{children}</span>,
  img: ({ alt }) => <span className="markdown-image">〔图片{alt ? `：${alt}` : ''}〕</span>,
  pre: ({ children }) => <pre tabIndex={0} aria-label="代码块">{children}</pre>,
  table: ({ children }) => <div className="markdown-table"><table>{children}</table></div>,
};

export const MessageMarkdown = memo(function MessageMarkdown({ text }: { text: string }) {
  return <div className="message-markdown"><Markdown skipHtml remarkPlugins={plugins} components={components}
    urlTransform={url => /^https?:\/\//i.test(url) ? url : undefined}>{text}</Markdown></div>;
});
