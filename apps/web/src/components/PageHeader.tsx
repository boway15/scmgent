import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  className?: string;
};

export function PageHeader({ title, description, children, className }: PageHeaderProps) {
  return (
    <div className={cn('mb-6 flex items-center justify-between gap-4', className)}>
      <div>
        <h1 className="text-page-title text-text-main">{title}</h1>
        {description ? <p className="mt-1 text-sm text-text-sub">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}
