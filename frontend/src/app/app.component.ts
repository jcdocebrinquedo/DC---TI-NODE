import { Component, OnInit, ChangeDetectorRef, HostListener } from '@angular/core';
import { Router, NavigationEnd, RouterOutlet, RouterLink, RouterLinkActive } from '@angular/router';
import { filter } from 'rxjs/operators';
import { CommonModule } from '@angular/common';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { TabPreloaderService } from './core/services/tab-preloader.service';
import { BackgroundTasksService } from './core/services/background-tasks.service';
import { HostnameInfo, HostnameService } from './features/hostname/hostname.service';
import { ToastService } from './shared/services/toast.service';
import { ToastContainerComponent } from './shared/components/toast-container/toast-container.component';
import { CommandPaletteComponent } from './shared/components/command-palette/command-palette.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [
    RouterOutlet,
    RouterLink,
    RouterLinkActive,
    CommonModule,
    MatIconModule,
    MatProgressBarModule,
    ToastContainerComponent,
    CommandPaletteComponent
  ],
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit {
  title = 'Sistema de manutenção - DC - TI';
  mobileMenuOpen = false;
  paletteOpen = false;
  pcHostname = '';
  copiedHostname = false;

  constructor(
    public preloader: TabPreloaderService,
    public tasks: BackgroundTasksService,
    private hostnameService: HostnameService,
    private toast: ToastService,
    private router: Router,
    private cdr: ChangeDetectorRef
  ) {}

  @HostListener('window:beforeunload', ['$event'])
  onBeforeUnload(event: BeforeUnloadEvent): void {
    if (this.tasks.hasActiveTasks()) {
      event.preventDefault();
      event.returnValue = '';
    }
  }

  isTabBarVisible(key: string): boolean {
    return this.tasks.isTabRunning(key) || this.preloader.isLoading(key);
  }

  getTabBarMode(key: string): 'determinate' | 'indeterminate' {
    if (this.tasks.isTabRunning(key)) {
      return this.tasks.getTabProgress(key) !== null ? 'determinate' : 'indeterminate';
    }
    return 'determinate';
  }

  getTabBarValue(key: string): number {
    if (this.tasks.isTabRunning(key)) {
      return this.tasks.getTabProgress(key) ?? 0;
    }
    return this.preloader.getProgress(key);
  }

  copiarHostname(): void {
    if (!this.pcHostname || !navigator.clipboard) return;
    navigator.clipboard.writeText(this.pcHostname).then(() => {
      this.copiedHostname = true;
      this.toast.success('Hostname copiado', this.pcHostname);
      this.cdr.detectChanges();
      setTimeout(() => {
        this.copiedHostname = false;
        this.cdr.detectChanges();
      }, 1500);
    });
  }

  ngOnInit(): void {
    this.preloader.startPreloadAll();
    this.syncHostnameFromPreloader();
    this.preloader.stateChanged$.subscribe(() => {
      this.syncHostnameFromPreloader();
      this.cdr.detectChanges();
    });
    this.tasks.tasksChanged$.subscribe(() => {
      this.cdr.detectChanges();
    });
    this.router.events.pipe(filter((e) => e instanceof NavigationEnd)).subscribe(() => {
      this.cdr.detectChanges();
    });
  }

  private syncHostnameFromPreloader(): void {
    const cached = this.preloader.getCachedData<HostnameInfo>('hostname');
    if (cached?.active_name) {
      this.pcHostname = cached.active_name;
      return;
    }
    if (!this.pcHostname && !this.preloader.isLoading('hostname')) {
      this.hostnameService.getInfo().subscribe({
        next: (res) => {
          if (res.data?.active_name) {
            this.pcHostname = res.data.active_name;
            this.cdr.detectChanges();
          }
        }
      });
    }
  }

  toggleMobileMenu(): void {
    this.mobileMenuOpen = !this.mobileMenuOpen;
    this.cdr.detectChanges();
  }

  closeMobileMenu(): void {
    this.mobileMenuOpen = false;
    this.cdr.detectChanges();
  }

  onNavClick(event: Event, key: string): void {
    if (this.preloader.isLoading(key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    this.mobileMenuOpen = false;
    this.cdr.detectChanges();
  }
}
