import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import './styles/tokens.css'
import './styles/app.css'
import './styles/markdown.css'
import App from './App'

if (location.hash === '#capture') document.documentElement.dataset.capture = 'true'

createRoot(document.getElementById('root')!).render(<App />)
