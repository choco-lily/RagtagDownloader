const yargs = require('yargs/yargs');
const { hideBin } = require('yargs/helpers');
const readline = require('readline');
const RagtagScraper = require('./scraper');

const argv = yargs(hideBin(process.argv))
    .usage('Usage: $0 <channel_input> [options]')
    .positional('channel_input', {
        describe: 'Channel URL or ID',
        type: 'string'
    })
    .option('output', {
        alias: 'o',
        type: 'string',
        description: 'Output directory',
        default: './downloads'
    })
    .option('use-channel-id', {
        type: 'boolean',
        description: 'Use Channel ID for folder name instead of Title',
        default: false
    })
    .option('use-video-id', {
        type: 'boolean',
        description: 'Use Video ID for folder/file names instead of Title',
        default: false
    })
    .help()
    .argv;

const channelInput = argv._[0];

if (!channelInput) {
    console.error('Please provide a channel URL or ID.');
    process.exit(1);
}

const scraper = new RagtagScraper({
    outputDir: argv.output,
    useChannelId: argv['use-channel-id'],
    useVideoId: argv['use-video-id']
});

scraper.on('log', (msg) => console.log(`[LOG] ${msg}`));
scraper.on('error', (msg) => console.error(`[ERROR] ${msg}`));
scraper.on('done', (msg) => console.log(`[DONE] ${msg}`));
scraper.on('progress', (info) => {
    // Basic terminal update
    if (process.stdout.isTTY) {
        process.stdout.clearLine();
        process.stdout.cursorTo(0);
        process.stdout.write(`Downloading: ${info.filename} [${info.percent}%] ${info.speed} (ETA: ${info.eta})`);
    }
});

scraper.on('confirmation-needed', async (info) => {
    console.log('\n--- Confirmation Needed ---');
    console.log(`Video Count: ${info.videoCount}`);
    console.log(`Total Download Size: ${info.totalSizeStr}`);
    console.log(`Available Disk Space: ${info.freeSpaceStr}`);
    
    console.log('\nVideo List:');
    info.videoList.forEach(v => {
        console.log(` - [${v.size}] ${v.name}`);
    });
    console.log(''); // newline

    if (info.freeSpaceBytes > 0 && info.totalSizeBytes > info.freeSpaceBytes) {
        console.warn('WARNING: Not enough disk space!');
    }

    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout
    });

    rl.question('Do you want to proceed with the download? (y/n): ', (answer) => {
        rl.close();
        if (answer.toLowerCase() === 'y') {
            scraper.resumeDownload();
        } else {
            console.log('Download cancelled by user.');
            process.exit(0);
        }
    });
});

console.log(`Starting downloader for: ${channelInput}`);
scraper.start(channelInput);
