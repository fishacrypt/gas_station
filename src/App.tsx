import { BrowserRouter, Route, Routes } from 'react-router-dom'
import Layout from '@/components/Layout'
import Overview from '@/pages/Overview'
import SponsorConsole from '@/pages/SponsorConsole'
import Applications from '@/pages/Applications'
import DeveloperPortal from '@/pages/DeveloperPortal'
import Playground from '@/pages/Playground'
import Analytics from '@/pages/Analytics'
import Docs from '@/pages/Docs'

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Overview />} />
          <Route path="sponsor" element={<SponsorConsole />} />
          <Route path="applications" element={<Applications />} />
          <Route path="developers" element={<DeveloperPortal />} />
          <Route path="playground" element={<Playground />} />
          <Route path="analytics" element={<Analytics />} />
          <Route path="docs" element={<Docs />} />
          <Route path="*" element={<Overview />} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
