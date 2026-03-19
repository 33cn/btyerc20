import {
    showLoggedInUI,
    showLoggedOutUI,
    initConnectWalletUI,
    payFromUiInit,
    payFromCoinUi,
    priceUiInit, ExchangeRateUi, TipBoxUi
} from './ui.js';
import {BlockchainHelper} from './blockchain.js';
import {WalletConnectHelper} from './walletConnect.js';
import {getExchangeNum, noticeTxInfo} from './ticker.js';
import {getUA} from 'react-device-detect';


const blockchainHelper = new BlockchainHelper();
const walletConnectHelper = new WalletConnectHelper();

let myAddress = sessionStorage.getItem("userAddress");

window.connectWallet = async function(isOKX = false){
    try {
        let provider = isOKX ? window.okxwallet : window.ethereum;
        const account = await blockchainHelper.connectWallet(provider, 'BSC');
        sessionStorage.setItem('userAddress', account);
        sessionStorage.setItem('connectWallet', "ethereum");
        showLoggedInUI();
        changeBalance();
    } catch (error) {
        console.error('Failed to connect wallet:', error);
    }
}

window.connectWalletByWalletConnect = async function(){
    try{
        $('#supportedWallet').modal('hide');
        console.log("walletConnectHelper:", walletConnectHelper);
        console.log("walletProviderInit");
        await walletConnectHelper.walletProviderInit('BSC');
        sessionStorage.setItem('connectWallet', "WalletConnect");
        showLoggedInUI();
        changeBalance();
    }catch (e) {
        console.error('Failed to connect wallet:', e);
    }
}

window.disconnectWallet = async function(){
    try {
        if(sessionStorage.getItem("connectWallet") === "WalletConnect"){
            return await walletConnectHelper.disconnectWallet();
        }else{
            return await blockchainHelper.disconnectWallet();
        }
    } catch (error) {
        console.error('Failed to disconnect wallet:', error);
        return false;
    }
}


window.getBalance = async function(chainName,  coin){
    console.log("getBalance");
    if(sessionStorage.getItem("connectWallet") === "WalletConnect"){
        return await walletConnectHelper.getBalance(chainName, coin);
    }
    return await blockchainHelper.getBalance(chainName, coin);
}

window.getNetwork = async function() {
    try {
        return await blockchainHelper.getNetwork();
    } catch (error) {
        console.error('Failed to get network:', error);
    }
};

window.sendTransaction = async function(){
    let tipContent;
    let tipTitle = "交易状态";
    try {
        tipContent = "交易处理中，请不要关闭窗口。";
        TipBoxUi("tipModal", tipTitle, tipContent, "Open", false);
        const to = import.meta.env.VITE_RECEIVE_ADDRESS;
        const selectCoin = $('#select_coin').val();
        const selectChain = $('#select_chain').val();
        let btyAmount = $('input[name="exchange_num"]:checked').val();
        let amount = "0";
        const form = sessionStorage.getItem("userAddress");
        if(form === ""  || form === null){
            throw new Error("请先连接钱包。");
        }else{
            const walletBalance = $('#account_num').text();
            const response = await getExchangeNum(btyAmount, selectCoin);
            amount = response.Cost;
            tipContent = "<p>成功获取汇率:</p><p>"+btyAmount+"BTY ≈ " + amount +" " +selectCoin+"</p>";
            TipBoxUi("tipModal", tipTitle, tipContent,"Change");
            if(Number(walletBalance) < amount){
                throw new Error("钱包余额不足。");
            }else{
                let tx, txReceipt;
                const connectType = sessionStorage.getItem("connectWallet");
                tipContent = "正在创建交易 ......";
                TipBoxUi("tipModal", tipTitle, tipContent,"Change");
                if(connectType === "WalletConnect"){
                    tx = await walletConnectHelper.createTransaction(form, to, selectChain, selectCoin, amount);
                    tipContent = "交易创建成功，正在发送交易....";
                    TipBoxUi("tipModal", tipTitle, tipContent,"Change");
                    txReceipt = await walletConnectHelper.sendTransaction(tx);
                }else{
                    tx = await blockchainHelper.createTransaction(form, to, selectChain, selectCoin, amount);
                    tipContent = "Transaction created successfully, sending transaction now....";
                    TipBoxUi("tipModal", tipTitle, tipContent,"Change");
                    txReceipt = await blockchainHelper.sendTransaction(tx);
                }
                tipContent = "交易已发送到区块链，交易哈希值:<p style='font-weight: bold;'>" + txReceipt.hash + "</p><p>正在请求发送BTY，请稍候......</p>";
                TipBoxUi("tipModal", tipTitle, tipContent,"Change");
                const result = await noticeTxInfo(form, to, btyAmount ,amount, txReceipt.hash);
                if(result.error === null && result.result != null){
                    tipContent = "<p>交易已完成!</p>  <p>凭证编号: "+result.result+".</p> <p>兑换的BTY将稍后发送到您的账户。</p>" +
                        "\n";
                }else{
                    tipContent = "交易已完成，但通知BTY存款失败。错误信息: <span style='color: red;'>"+result.error+". </span>请联系客服寻求帮助! ";
                }
                TipBoxUi("tipModal", tipTitle, tipContent,"Show_closeButton");
            }
        }
    } catch (error) {
        let message = error.message;
        if(error && error.error && error.error.message){
            message = error.error.message;
        }
        tipContent = "交易过程中出现问题，请稍后重试。错误: <p style='color: red;'>"+message+"</p>";
        TipBoxUi("tipModal", tipTitle, tipContent, "Show_closeButton");
    }
}

async function autoLogin(){
    const loginAddr = sessionStorage.getItem("userAddress");
    const loginType = sessionStorage.getItem("connectWallet");
    let isLogin = !!(loginAddr && loginAddr !== "");
    
    // 只有当sessionStorage中存在登录信息时才自动登录
    // 移除了移动设备强制自动连接的逻辑，尊重用户的断开选择
    if(isLogin){
        if(loginType === "WalletConnect"){
            await connectWalletByWalletConnect();
        }else{
            if (/OKApp/i.test(getUA)){
                await connectWallet(true);
            }else{
                await connectWallet(false);
            }
        }
    }
    // 注释掉移动设备自动连接逻辑，避免断开后自动重新连接
    /*else if(isMobile){
        if (/OKApp/i.test(getUA)
            || /imToken/i.test(getUA)
            || /MetaMask/i.test(getUA)
            || /imToken/i.test(getUA)
            || /TokenPocket/i.test(getUA)
        ){
            if(/OKApp/i.test(getUA)){
                await connectWallet(true);
            }else{
                await connectWallet(false);
            }
            changeBalance();
        }
    }*/
}

function changeBalance(){
    let selectCoin = $('#select_coin').val();
    let selectChain = $('#select_chain').val();
    getBalance(selectChain, selectCoin).then((balance) => {
        console.log("balance:", balance);
        const formattedBalance = parseFloat(balance).toFixed(4);
        $('#account_num').text(formattedBalance);
    });
}


window.changeChain = function(event){
    let selectCoin = $('#select_coin').val();
    const chainString = $(event).attr("id");
    const chain = chainString.replace(new RegExp("_sl", 'g'), '');
    payFromCoinUi(chain);
    $('#support_chains button').removeClass('filter__button_active');
    $('#' + chainString).addClass("filter__button_active");
    $('#coin_li_' + selectCoin).addClass("combobox-dropdown-item_active");
    $('#chain_select_show').text("选择网络：" + chain);
}

window.selectCoin = function (event){
    console.log("in selectCoin");
    const coinString = $(event).attr("id");
    const coin = coinString.replace(new RegExp("coin_li_", 'g'), '');
    const chainID = $('.filter__button_active').attr('id');
    const chain = chainID.replace(new RegExp("_sl", 'g'), '');
    const src = $('#coin_li_' + coin + ' img').attr('src');
    $('#select_coin').val(coin);
    $('#select_chain').val(chain);
    $('#select_coin_img').attr('src', src);
    $('#select_coin_name').text(coin);
    $('#support_select_coins li').removeClass("combobox-dropdown-item_active");
    $(event).addClass("combobox-dropdown-item_active");
    $('#currencyOptions').modal('hide');
    priceUiInit();
    ExchangeRateUi();
    myAddress = sessionStorage.getItem("userAddress");
    if(myAddress){
        getBalance(chain, coin).then((balance) => {
            const formattedBalance = parseFloat(balance).toFixed(4);
            $('#account_num').text(formattedBalance);
        });
    }
}


$(document).ready(function() {
    const initTickerString = sessionStorage.getItem('ticker');
    const initTicker = JSON.parse(initTickerString);
    if(initTicker === null || !initTicker.hasOwnProperty("BTY-USDT")){
        sessionStorage.setItem('ticker', JSON.stringify({"BTY-USDT":0, "BNB-USDT":0}));
    }
    //getTicker();

    initConnectWalletUI();
    payFromUiInit();
    if(myAddress){
        showLoggedInUI();
    }else{
        showLoggedOutUI();
    }
    priceUiInit();
    ExchangeRateUi();

    (async function() {
        await autoLogin();
    })();

    $('input[type="radio"][name="exchange_num"]').on('change', function() {
        if ($(this).is(':checked')) {
            ExchangeRateUi();
        }
    });

    $(document).on('change', '#exchange_num', function (){
        ExchangeRateUi();
    });

    $('#sendTxButton').off("click").on("click", async function (){
        const exchangeDom = $('#send_exchange');
        $('#dialogModal').modal('hide');
        exchangeDom.attr('disabled', 'disabled');
        await sendTransaction();
        exchangeDom.removeAttr('disabled');
    });

    $('#send_exchange').off("click").on("click", async function (){
        $('#dialogModal').modal('show');
        $('#dialogModal .modal-title').text("确认兑换?");
        $('#dialogModal .modal-body').html("<p>您确定要继续此兑换操作吗?</p>");
    });

    $('#disconnect_wallet').off("click").on("click", async function(){
        await disconnectWallet();
        alert("钱包已断开连接");
        location.reload();
    });

    $('#tipModal').on('hidden.bs.modal', function () {
        changeBalance();
    });

});