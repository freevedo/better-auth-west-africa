import type { ReactNode } from "react";
import "./style.css";

export const metadata = { title: "Connexion par téléphone" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
