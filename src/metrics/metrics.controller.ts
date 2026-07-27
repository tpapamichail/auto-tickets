import { Controller, Get, Logger, Res, UseGuards } from '@nestjs/common';
// `import type`: το `isolatedModules` + `emitDecoratorMetadata` απαιτεί τα
// types που εμφανίζονται σε decorated signature να μην είναι value imports.
import type { Response } from 'express';

import { TriageQueueMetrics } from '../queue/queue.module';
import { MetricsAuthGuard } from './metrics-auth.guard';
import { MetricsService } from './metrics.service';

/**
 * Το scrape endpoint του Prometheus.
 *
 * Το `triage_queue_depth` είναι η μόνη μετρική που **δεν** την σπρώχνει
 * κάποιο άλλο module: το βάθος της ουράς ζει στο Redis, οπότε το διαβάζουμε
 * τη στιγμή του scrape (pull). Έτσι η τιμή δεν «παγώνει» όταν η pipeline
 * είναι αδρανής και δεν χρειάζεται δεύτερο χρονόμετρο στο background.
 */
@UseGuards(MetricsAuthGuard)
@Controller('metrics')
export class MetricsController {
  private readonly logger = new Logger(MetricsController.name);

  constructor(
    private readonly metricsService: MetricsService,
    private readonly triageQueueMetrics: TriageQueueMetrics,
  ) {}

  @Get()
  async scrape(
    @Res({ passthrough: true }) response: Response,
  ): Promise<string> {
    await this.refreshQueueDepth();

    response.setHeader('Content-Type', this.metricsService.contentType);
    return this.metricsService.render();
  }

  /**
   * Πεσμένο Redis **δεν** ρίχνει το `/metrics`. Αν το scrape γύριζε 500 θα
   * χανόταν ταυτόχρονα κάθε άλλη μετρική — ακριβώς τη στιγμή που τη χρειάζεσαι
   * περισσότερο για να καταλάβεις τι έσπασε. Το gauge κρατά την τελευταία
   * γνωστή τιμή του και η αποτυχία φαίνεται στο `/health`.
   */
  private async refreshQueueDepth(): Promise<void> {
    try {
      const depth = await this.triageQueueMetrics.getQueueDepth();
      this.metricsService.setQueueDepth(depth);
    } catch (error) {
      this.logger.warn(
        `Αδύνατη η ανάγνωση του βάθους της ουράς για το scrape: ${
          error instanceof Error ? error.message : 'άγνωστο σφάλμα'
        }`,
      );
    }
  }
}
