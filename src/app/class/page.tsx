import dynamic from "next/dynamic";

const TeachingPortal = dynamic(() => import("@/components/TeachingPortal"), {
  ssr: false,
});

export default function Page() {
  return <TeachingPortal />;
}
