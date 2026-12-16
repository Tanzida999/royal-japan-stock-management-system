import { ArrowLeft } from 'lucide-react';
import { useGoBack } from '@/lib/back';
import { Button } from '@/components/ui/button';
import type { ReactNode } from 'react';
export function RegisterLabel({en}:{en:string}) {return <span className="flex flex-col whitespace-normal"><span>{en}</span></span>;}
export function RegisterShell({title,children,actions,footer,onBack}:{title:string;children:ReactNode;actions?:ReactNode;footer?:ReactNode;onBack?:()=>void}) {
 const goBack=useGoBack('/home');
 return <section className="register min-w-0 space-y-6 pb-48"><div className="page-toolbar border-b pb-4"><div className="flex min-w-0 items-center gap-3"><Button variant="ghost" size="icon" className="shrink-0" aria-label="Back" onClick={onBack??goBack}><ArrowLeft/></Button><h1 className="min-w-0 text-2xl font-semibold"><RegisterLabel en={title}/></h1></div>{actions&&<div className="flex min-w-0 flex-wrap gap-2">{actions}</div>}</div>{children}{footer&&<div className="no-print register-footer fixed inset-x-0 bottom-0 z-20 border-t bg-card pt-3"><div className="app-container register flex flex-wrap items-center justify-end gap-2 [&>a]:whitespace-normal [&>button]:whitespace-normal">{footer}</div></div>}</section>;
}