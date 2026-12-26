import { createRoot } from 'react-dom/client';
import { Chat } from './Chat.tsx';
import { Ops } from './Ops.tsx';
import './styles.css';

const chat = location.pathname.match(/^\/chat\/([\w-]+)$/);
createRoot(document.getElementById('root')!).render(chat ? <Chat token={chat[1]!} /> : <Ops />);
