
import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fortawesome/fontawesome-free/css/all.min.css';
import './index.css';
import './daily-style.css';
import App from './App';
import PayAdmin from './pages/PayAdmin';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

// 运营查询页入口：?admin=pay（独立页面，不加载主站逻辑）
const isPayAdmin = typeof window !== 'undefined'
  && new URLSearchParams(window.location.search).get('admin') === 'pay';

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    {isPayAdmin ? <PayAdmin /> : <App />}
  </React.StrictMode>
);
