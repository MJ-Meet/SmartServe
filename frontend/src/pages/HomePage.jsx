import { HeroSection } from '../components/landing/HeroSection';
import { InterfacesSection } from '../components/landing/InterfacesSection';
import { WorkflowSection } from '../components/landing/WorkflowSection';
import { ArchitectureSection } from '../components/landing/ArchitectureSection';
import { SystemHealthSection } from '../components/landing/SystemHealthSection';

export function HomePage() {
  return (
    <>
      <HeroSection />
      <InterfacesSection />
      <WorkflowSection />
      <ArchitectureSection />
      <SystemHealthSection />
    </>
  );
}
