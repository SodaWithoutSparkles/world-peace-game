import './styles/paper.css';
import { mountApp } from './ui/app.ts';

const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app root element');
}

mountApp(root);
