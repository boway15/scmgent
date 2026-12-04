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
    <div className={cn('mb-6 flex flex-wrap items-start gap-3', className)}>
      <div className="min-w-0 flex-1">
        <h1 className="text-page-title text-text-main">{title}</h1>
        {description ? <p className="mt-1 max-w-3xl text-sm text-text-sub">{description}</p> : null}
      </div>
      {children ? (
        <div className="ml-auto inline-flex max-w-full flex-wrap items-center justify-end gap-2">
          {children}
        </div>
      ) : null}
    </div>
  );
}
