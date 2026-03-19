import {BlockchainHelper} from './blockchain.js';
import { EthereumProvider } from '@walletconnect/ethereum-provider';
import {ethers} from "ethers";


export class WalletConnectHelper extends BlockchainHelper{

    constructor() {
        super();
        this.walletConnectProvider = null;
        this.provider = null;
        this.signer = null;
        this.account = null;
    }

    async walletProviderInit(requiredChainName){
        console.log("walletProviderInit");
        const session = this.restoreSession();
        console.log("walletProviderInit session:", session);
        let baseOpts = {
             projectId: import.meta.env.VITE_WALLETCONNECT_PID,
             relayUrl: 'wss://relay.walletconnect.org',
             metadata: {
                 name: 'BTY Exchange',
                 description: 'quick exchange USDT(BEP20) to BTY',
                 url: import.meta.env.VITE_DAPP_HTTPS_URL,
                 icons: [import.meta.env.VITE_DAPP_ICONS]
             },
             showQrModal: true,
             chains: [56],
             optionalChains: [56],
             qrModalOptions: {
                themeMode: "light"
             },
             rpcMap:{
                 56: 'https://bsc-dataseed.bnbchain.org'
             }
        };
        let opts = baseOpts;
        let isSession = false;
        if(session){
            opts['session'] = session;
            opts['showQrModal'] = false;
            try{
                this.walletConnectProvider = await EthereumProvider.init(opts);
                if (!this.walletConnectProvider.connected) {
                    throw new Error("Restored session is invalid.");
                }
                isSession = true;
            }catch (e) {
                console.error("Failed to restore session:", e);
                this.clearSession();
                this.walletConnectProvider = await EthereumProvider.init(baseOpts);
            }
        }else{
            this.walletConnectProvider = await EthereumProvider.init(baseOpts);
        }

        this.initializeEventListeners();
        await this.connectWallet(isSession, requiredChainName);
    }

    initializeEventListeners(){

        this.walletConnectProvider.on('connect',async(payload) => {
            try {
                console.log("connect event:", payload);
                this.provider = new ethers.BrowserProvider(this.walletConnectProvider);
                this.signer = await this.provider.getSigner();
                this.account = await this.signer.getAddress();
                console.log("Connected wallet session:", this.walletConnectProvider.session);
                this.saveSession(this.walletConnectProvider.session);
            } catch (err) {
                console.error('Error during connect event handling:', err);
            }
        });

        this.walletConnectProvider.on('display_uri',async(uri) => {
            console.log("display_uri", uri);
        });

        this.walletConnectProvider.on('disconnect', async(payload) => {
            console.log("disconnect event", payload);
            await this.disconnectWallet();
        });

        this.walletConnectProvider.on('chainChanged',async (payload) => {
            console.log("chainChanged event", payload);
        });

        this.walletConnectProvider.on('accountsChanged',async (accounts) => {
            console.log("accountsChanged event", accounts);
            //await this.refreshAccountInfo()
        });

        this.walletConnectProvider.on('session_update', async(payload) => {
            console.log("session_update event", payload);
            this.saveSession(this.walletConnectProvider.session);
        });
    }

    async connectWallet(isConnected=false, requiredChainName = 'BSC'){
        try {
            console.log("connectWallet");
            if(!isConnected){
                console.log("await walletConnectProvider.connect");
                await this.walletConnectProvider.connect();
            }

            if(!this.provider){
                this.provider = new ethers.BrowserProvider(this.walletConnectProvider);
            }
            console.log("Checking network...");
            await this.checkNetwork(requiredChainName);
            if(!this.signer){
                this.signer = await this.provider.getSigner();
            }
            console.log("Getting accounts...");
            const accounts = await this.getAccounts();
            console.log("Accounts obtained:", accounts);
            console.log("Getting address...");
            this.account = await this.signer.getAddress();
            console.log("Account address:", this.account);
            // 设置sessionStorage
            sessionStorage.setItem('userAddress', this.account);
            sessionStorage.setItem('connectWallet', 'WalletConnect');
            
            // 更新UI显示登录状态
            if (typeof window !== 'undefined' && window.showLoggedInUI) {
                window.showLoggedInUI();
            }
            
            console.log('User is connected:', {address: this.account, type: 'WalletConnect'});
            return this.account;
        }catch (error) {
            console.error('Failed to connect wallet:', error);
            throw error;
        }
    }

    async refreshAccountInfo() {
        this.signer = await this.provider.getSigner();
        this.account = await this.signer.getAddress();
        sessionStorage.setItem('userAddress', this.account);
        console.log("Refreshed account info:", this.account);
    }

    async sendTransaction(tx){
        return new Promise(async (resolve, reject) => {
            try {
                if (!this.walletConnectProvider.connected) {
                    throw new Error('Wallet not connected');
                }
                if (!this.provider) {
                    this.provider = new ethers.BrowserProvider(this.walletConnectProvider);
                }
                if (!this.signer) {
                    this.signer = await this.provider.getSigner();
                }
                const sendTx = await this.signer.sendTransaction(tx);
                resolve(sendTx);
            }catch (error) {
               reject(error);
            }
        });
    }

    saveSession(session) {
        if (session) {
            localStorage.setItem('walletConnectSession', JSON.stringify(session));
        }
    }

    restoreSession() {
        const sessionData = localStorage.getItem('walletConnectSession');
        if (sessionData) {
            try {
                return JSON.parse(sessionData);
            } catch (error) {
                console.error('Failed to parse session data:', error);
            }
        }
        return null;
    }

    clearSession() {
        localStorage.removeItem('walletConnectSession');
    }

    async disconnectWallet() {
        console.log("in disconnectWallet");
        if(this.walletConnectProvider){
            await this.walletConnectProvider.disconnect();
        }
        this.provider = null;
        this.signer = null;
        this.account = null;
        this.walletConnectProvider = null;
        this.clearSession();
        sessionStorage.removeItem('userAddress');
        sessionStorage.removeItem('connectWallet');
    }

}