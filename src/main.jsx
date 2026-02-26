import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import GifMaker from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <GifMaker />
  </StrictMode>,
)
