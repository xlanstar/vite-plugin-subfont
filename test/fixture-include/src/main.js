import '../style.css'
import { messages } from './messages.js'

// The text only exists at runtime: `include` keeps it.
document.getElementById('app').textContent = messages.join(' ')
